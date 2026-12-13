import type { FetchFunction, Model, Provider } from "@earendil-works/pi-ai";
import * as anthropic from "@earendil-works/pi-ai/api/anthropic-messages";
import * as chat from "@earendil-works/pi-ai/api/openai-completions";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function testDispatch<TApi extends "openai-completions" | "anthropic-messages">(
	api: TApi,
	adapter: Pick<Provider<TApi>, "stream" | "streamSimple">,
) {
	const physical: Model<TApi> = {
		id: "chat",
		name: "Chat",
		provider: "test",
		api,
		baseUrl: "https://test.invalid/v1",
		input: ["text"],
		reasoning: false,
		contextWindow: 200_000,
		maxTokens: 8192,
		cost: { input: 10, output: 20, cacheRead: 0.5, cacheWrite: 12 },
		promptCache: { short: 300 },
	};

	describe(`${api} cache warm transport`, () => {
		it.each(["expiry", "deadline", "exception"])(
			"stops a replay invalidated during SDK request preparation: %s",
			async (cause) => {
				const entries: number[] = [];
				const send = vi.fn<FetchFunction>(async () => {
					entries.push(Date.now());
					if (api === "anthropic-messages") {
						const events = [
							{
								type: "message_start",
								message: { id: "msg_1", usage: { input_tokens: 100_000, output_tokens: 0 } },
							},
							{ type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
							{ type: "content_block_stop", index: 0 },
							{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
							{ type: "message_stop" },
						];
						return new Response(
							events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
							{
								headers: { "content-type": "text/event-stream" },
							},
						);
					}
					const chunk = {
						choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
						usage: { prompt_tokens: 100_000, completion_tokens: 1 },
					};
					return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
						headers: { "content-type": "text/event-stream" },
					});
				});
				vi.stubGlobal("fetch", send);
				const runtime = await ModelRuntime.create({
					credentials: AuthStorage.inMemory(),
					modelsPath: null,
					allowModelNetwork: false,
				});
				const provider: Provider<TApi> = {
					id: physical.provider,
					name: physical.name,
					auth: { apiKey: { name: "Test", resolve: async () => ({ auth: { apiKey: "test" } }) } },
					getModels: () => [physical],
					stream: adapter.stream,
					streamSimple: adapter.streamSimple,
				};
				runtime.registerNativeProvider(provider);
				const canWarmCache = vi.fn(() => cause !== "expiry" || Date.now() < 270_001);
				const route = vi.fn(() => ({ model: physical, thinkingLevel: "off" as const, canWarmCache }));
				runtime.registerVirtualModel({ id: "auto", name: "Auto", provider: "router", route });
				await runtime.refresh({ allowNetwork: false });
				const decisions = vi.fn(() => ({ action: "warm" as const }));
				const serialize = vi.fn(() => {
					if (cause === "expiry") vi.setSystemTime(270_001);
					if (cause === "deadline") vi.setSystemTime(285_001);
					if (cause === "exception") {
						canWarmCache.mockImplementationOnce(() => {
							throw new Error("Cannot confirm route");
						});
					}
				});
				const extension: ExtensionFactory = (pi) => {
					pi.on("cache_warming_decision", decisions);
					pi.on("before_provider_request", ({ payload }) => {
						if (decisions.mock.calls.length !== 1 || serialize.mock.calls.length) return;
						// The SDK serializes the body after Pi has awaited and checked the payload hook.
						return {
							toJSON() {
								serialize();
								return payload;
							},
						};
					});
				};
				const sessionManager = SessionManager.inMemory();
				const { session } = await createAgentSession({
					modelRuntime: runtime,
					model: runtime.getModel("router", "auto"),
					sessionManager,
					noTools: "all",
					settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
					resourceLoader: createTestResourceLoader({
						extensionsResult: await createTestExtensionsResult([extension]),
					}),
				});
				onTestFinished(() => session.dispose());
				vi.useFakeTimers({ now: 0 });
				await session.prompt("first");
				expect(session.getLastAssistantText()).toBe("ok");
				await vi.advanceTimersByTimeAsync(270_000);
				expect(serialize).toHaveBeenCalledOnce();
				expect(entries).toEqual([0]);
				await vi.advanceTimersByTimeAsync(300_000);
				expect(send).toHaveBeenCalledOnce();
				expect(route).toHaveBeenCalledOnce();
				expect(decisions).toHaveBeenCalledOnce();
				expect(sessionManager.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(0);
				expect(session.cacheWarmingStatus?.state).toBe("inactive");
				await session.prompt("next");
				expect(session.getLastAssistantText()).toBe("ok");
				expect(send).toHaveBeenCalledTimes(2);
				expect(route).toHaveBeenCalledTimes(2);
			},
		);
	});
}

testDispatch("openai-completions", chat);
testDispatch("anthropic-messages", anthropic);
