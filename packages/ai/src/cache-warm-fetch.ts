import type { FetchFunction, StreamOptions } from "./types.ts";

// Both SDKs await request preparation after onPayload and wrap fetch failures as connection errors.
// Keep the veto local to this refresh so it can't be mistaken for a retryable transport failure.
export function createCacheWarmFetch(options?: StreamOptions) {
	const canDispatch = options?.canDispatchCacheWarm;
	if (!canDispatch) return undefined;
	const send = options.fetch ?? globalThis.fetch;
	const signal = options.signal;
	const warm: { fetch: FetchFunction; vetoed: boolean } = {
		vetoed: false,
		fetch(input, init) {
			try {
				if (!canDispatch()) throw new Error("Cache refresh is no longer current");
				signal?.throwIfAborted();
				init?.signal?.throwIfAborted();
			} catch (error) {
				warm.vetoed = true;
				throw error;
			}
			return send(input, init);
		},
	};
	return warm;
}
