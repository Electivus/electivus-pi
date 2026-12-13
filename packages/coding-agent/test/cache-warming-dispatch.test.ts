import type { Model, Provider, StreamOptions } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { buildBaseOptions } from "@earendil-works/pi-ai/api/simple-options";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager, type UsageEntry } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

const target: Model<"anthropic-messages"> = {
	id: "physical",
	name: "Physical",
	provider: "test",
	api: "anthropic-messages",
	baseUrl: "https://test.invalid",
	input: ["text"],
	reasoning: false,
	contextWindow: 200_000,
	maxTokens: 8192,
	cost: { input: 10, output: 20, cacheRead: 0.5, cacheWrite: 12 },
	promptCache: { short: 300 },
};

function reply(tokens: number): Response {
	const events = [
		{
			type: "message_start",
			message: { id: "msg_1", model: target.id, usage: { input_tokens: tokens, output_tokens: 0 } },
		},
		{ type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
		{ type: "content_block_stop", index: 0 },
		{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
		{ type: "message_stop" },
	];
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

type Pause = "headers" | "payload" | "transport" | "response";

async function start(pause: Pause, tokens = 100_000) {
	const gate = Promise.withResolvers<void>();
	const sent: unknown[] = [];
	const checks: Array<boolean | undefined> = [];
	const requests: StreamOptions[] = [];
	const fetch = vi.fn(async (request: Request, canDispatch?: () => boolean) => {
		const payload: unknown = await request.json();
		if (sent.length === 1 && pause === "transport") await gate.promise;
		const allowed = canDispatch?.();
		checks.push(allowed);
		if (allowed === false) throw new Error("Replay no longer eligible");
		request.signal.throwIfAborted();
		sent.push(payload);
		if (sent.length === 2 && pause === "response") await gate.promise;
		return reply(tokens);
	});
	const runtime = await ModelRuntime.create({
		credentials: AuthStorage.inMemory(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	const provider: Provider<"anthropic-messages"> = {
		id: target.provider,
		name: target.name,
		auth: { apiKey: { name: "Test", resolve: async () => ({ auth: { apiKey: "test" } }) } },
		getModels: () => [target],
		stream,
		streamSimple(model, context, options) {
			const base = buildBaseOptions(model, context, options);
			requests.push(base);
			return streamSimple(model, context, {
				...options,
				fetch: (input, init) => fetch(new Request(input, init), base.canDispatchCacheWarm),
			});
		},
	};
	runtime.registerNativeProvider(provider);
	const decision = { expires: Infinity, valid: true, throws: false };
	const route = vi.fn(() => ({
		model: target,
		thinkingLevel: "off" as const,
		canWarmCache: () => {
			if (decision.throws) throw new Error("Route unavailable");
			return decision.valid && Date.now() < decision.expires;
		},
	}));
	runtime.registerVirtualModel({ id: "auto", name: "Auto", provider: "router", route });
	await runtime.refresh({ allowNetwork: false });
	const policy = vi.fn(() => ({ action: "warm" as const }));
	const hook = vi.fn(async ({ payload }: { payload: unknown }) => {
		if (sent.length === 1 && pause === "payload") await gate.promise;
		return Object.assign({}, payload, { temperature: 0.25 });
	});
	const extension: ExtensionFactory = (pi) => {
		pi.on("cache_warming_decision", policy);
		pi.on("before_provider_headers", async () => {
			if (sent.length === 1 && pause === "headers") await gate.promise;
		});
		pi.on("before_provider_request", hook);
	};
	const manager = SessionManager.inMemory();
	const { session } = await createAgentSession({
		modelRuntime: runtime,
		model: runtime.getModel("router", "auto"),
		sessionManager: manager,
		noTools: "all",
		settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
		resourceLoader: createTestResourceLoader({ extensionsResult: await createTestExtensionsResult([extension]) }),
	});
	onTestFinished(() => session.dispose());
	const events: UsageEntry[] = [];
	session.subscribe((event) => {
		if (event.type === "entry_appended" && event.entry.type === "usage") events.push(event.entry);
	});
	vi.useFakeTimers();
	decision.expires = Date.now() + 271_000;
	await session.prompt("hello");
	expect(session.getLastAssistantText()).toBe("ok");
	const before = session.getSessionStats().tokens.total;
	return { session, manager, before, decision, fetch, sent, checks, requests, events, route, gate, policy, hook };
}

async function setup(pause: Exclude<Pause, "headers">, tokens?: number) {
	const fixture = await start(pause, tokens);
	await vi.advanceTimersByTimeAsync(270_000);
	expect(fixture.hook).toHaveBeenCalledTimes(2);
	expect(fixture.fetch).toHaveBeenCalledTimes(pause === "payload" ? 1 : 2);
	expect(fixture.policy).toHaveBeenCalledOnce();
	return fixture;
}

afterEach(() => vi.useRealTimers());

describe("native cache warming dispatch", () => {
	it.each(["headers", "payload"] as const)("does not rearm after a temporary veto at %s", async (pause) => {
		const { decision, gate, session, sent, policy, events, route } = await start(pause);
		decision.expires = Infinity;
		const runtime = session.modelRuntime;
		const stream = runtime.streamSimple.bind(runtime);
		// Restore availability after the dispatch decision, before the warmer handles the result.
		vi.spyOn(runtime, "streamSimple").mockImplementationOnce((...args) => {
			const request = stream(...args);
			void request.result().then(() => {
				decision.valid = true;
			});
			return request;
		});
		await vi.advanceTimersByTimeAsync(270_000);
		decision.valid = false;
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(decision.valid).toBe(true);
		expect(sent).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(270_000);
		expect(sent).toHaveLength(1);
		expect(events).toHaveLength(0);
		expect(policy).toHaveBeenCalledOnce();
		expect(route).toHaveBeenCalledOnce();
		expect(session.cacheWarmingStatus?.state).toBe("inactive");

		await session.prompt("next");
		await vi.advanceTimersByTimeAsync(270_000);
		expect(route).toHaveBeenCalledTimes(2);
		expect(sent).toHaveLength(3);
		expect(events).toHaveLength(1);
	});

	it.each(["headers", "payload"] as const)("warms twice if restored before the %s check", async (pause) => {
		const { decision, gate, session, sent, policy, events, route } = await start(pause);
		decision.expires = Infinity;
		await vi.advanceTimersByTimeAsync(270_000);
		decision.valid = false;
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
		decision.valid = true;
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(events).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(sent).toHaveLength(3);
		expect(events).toHaveLength(2);
		expect(policy).toHaveBeenCalledTimes(2);
		expect(route).toHaveBeenCalledOnce();
	});

	it.each(["expiry", "revocation", "deadline", "cancellation"])("stops after the payload hook: %s", async (cause) => {
		const { gate, decision, session, fetch, route, events, policy } = await setup(
			"payload",
			cause === "revocation" ? 10 : 100_000,
		);
		if (cause === "expiry") await vi.advanceTimersByTimeAsync(1001);
		if (cause === "revocation") {
			expect(session.cacheWarmingStatus?.extensionOverride).toBe(true);
			decision.valid = false;
		}
		if (cause === "deadline") {
			decision.expires = Infinity;
			await vi.advanceTimersByTimeAsync(15_001);
		}
		if (cause === "cancellation") await session.setModel(target);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(fetch).toHaveBeenCalledOnce();
		expect(route).toHaveBeenCalledOnce();
		expect(policy).toHaveBeenCalledOnce();
		expect(events).toHaveLength(0);
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
	});

	it.each(["renewal", "reroute", "exception", "deadline", "cancellation", "branch"])(
		"lets a transport recheck after its own wait: %s",
		async (cause) => {
			const { gate, decision, session, checks, sent, route, policy, events, manager, hook } =
				await setup("transport");
			expect(sent).toHaveLength(1);
			if (cause === "renewal") await vi.advanceTimersByTimeAsync(1000);
			if (cause === "reroute") decision.valid = false;
			if (cause === "exception") decision.throws = true;
			if (cause === "deadline") {
				decision.expires = Infinity;
				await vi.advanceTimersByTimeAsync(15_001);
			}
			if (cause === "cancellation") await session.setModel(target);
			if (cause === "branch") manager.branch(manager.getBranch().at(-2)!.id);
			gate.resolve();
			await vi.advanceTimersByTimeAsync(300_000);
			expect(sent).toHaveLength(1);
			expect(checks).toEqual([undefined, false]);
			expect(route).toHaveBeenCalledOnce();
			expect(policy).toHaveBeenCalledOnce();
			expect(hook).toHaveBeenCalledTimes(2);
			expect(events).toHaveLength(0);
			expect(session.cacheWarmingStatus?.state).toBe("inactive");
		},
	);

	it("lets a provider query eligibility without cancelling or completing the replay", async () => {
		const { requests, gate, decision, sent, session, events, policy } = await setup("transport");
		const { canDispatchCacheWarm, signal } = requests[1];
		const timers = vi.getTimerCount();
		expect(canDispatchCacheWarm?.()).toBe(true);
		decision.valid = false;
		expect(canDispatchCacheWarm?.()).toBe(false);
		expect(canDispatchCacheWarm?.()).toBe(false);
		expect(signal?.aborted).toBe(false);
		expect(vi.getTimerCount()).toBe(timers);
		expect(sent).toHaveLength(1);
		expect(events).toHaveLength(0);
		expect(policy).toHaveBeenCalledOnce();
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
		expect(sent).toHaveLength(1);
	});

	it("exposes a synchronous guard only for the warm, not for the next real turn", async () => {
		const { gate, checks, requests, session, sent, route, events, hook } = await setup("transport");
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(events).toHaveLength(1);
		expect(requests[1].canDispatchCacheWarm?.()).toBe(false);
		await session.prompt("next");
		expect(checks).toEqual([undefined, true, undefined]);
		expect(requests[0]).not.toHaveProperty("canDispatchCacheWarm");
		expect(requests[2]).not.toHaveProperty("canDispatchCacheWarm");
		expect(sent).toHaveLength(3);
		expect(route).toHaveBeenCalledTimes(2);
		expect(hook).toHaveBeenCalledTimes(3);
	});

	it("passes the hook's replacement to a still valid replay", async () => {
		const { gate, sent, events, route, session } = await setup("payload");
		await vi.advanceTimersByTimeAsync(999);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(sent).toMatchObject([
			{ model: target.id, temperature: 0.25 },
			{ model: target.id, temperature: 0.25, max_tokens: 1 },
		]);
		expect(route).toHaveBeenCalledOnce();
		expect(events).toHaveLength(1);
		expect(session.cacheWarmingStatus?.state).toBe("scheduled");
	});

	it("rearms after a timely send with a response past the old deadline", async () => {
		const { gate, decision, session, events, sent, route, policy } = await setup("response");
		decision.expires = Infinity;
		await vi.advanceTimersByTimeAsync(15_001);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(events).toHaveLength(1);
		expect(sent).toHaveLength(2);
		expect(session.cacheWarmingStatus?.state).toBe("scheduled");
		await vi.advanceTimersByTimeAsync(270_000);
		expect(sent).toHaveLength(3);
		expect(events).toHaveLength(2);
		expect(policy).toHaveBeenCalledTimes(2);
		expect(route).toHaveBeenCalledOnce();
	});

	it("counts a successful send even if the route expires before its response", async () => {
		const { gate, fetch, manager, session, events, before, route, policy } = await setup("response");
		await vi.advanceTimersByTimeAsync(1001);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(events).toMatchObject([{ kind: "cache_warm", model: target.id, usage: { totalTokens: 100_001 } }]);
		expect(manager.getBranch().filter((entry) => entry.type === "usage")).toEqual(events);
		expect(session.getSessionStats().tokens.total - before).toBe(100_001);
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
		await vi.advanceTimersByTimeAsync(300_000);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(policy).toHaveBeenCalledOnce();
		expect(route).toHaveBeenCalledOnce();
	});

	it.each(["session", "branch", "prefix", "selection", "superseded"])(
		"discards a stale response: %s",
		async (change) => {
			const { gate, session, manager, events } = await setup("response");
			if (change === "session") manager.newSession();
			if (change === "branch") manager.branch(manager.getBranch().at(-2)!.id);
			if (change === "prefix") session.agent.state.messages.shift();
			if (change === "selection") await session.setModel(target);
			if (change === "superseded") await session.prompt("next");
			gate.resolve();
			await vi.advanceTimersByTimeAsync(0);
			expect(events).toHaveLength(0);
			expect(manager.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(0);
			expect(session.cacheWarmingStatus?.state).toBe(change === "superseded" ? "scheduled" : "inactive");
		},
	);
});
