import type { FetchFunction, Model, Provider } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

const physical: Model<"openai-completions"> = {
	id: "chat",
	name: "Chat",
	provider: "test",
	api: "openai-completions",
	baseUrl: "https://test.invalid/v1",
	input: ["text"],
	reasoning: false,
	contextWindow: 200_000,
	maxTokens: 8192,
	cost: { input: 10, output: 20, cacheRead: 0.5, cacheWrite: 12 },
	promptCache: { short: 300 },
};

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("Chat Completions cache warm transport", () => {
	it.each(["expiry", "deadline", "exception"])(
		"stops a replay invalidated during SDK request preparation: %s",
		async (cause) => {
			const entries: number[] = [];
			const send = vi.fn<FetchFunction>(async () => {
				entries.push(Date.now());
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
			const provider: Provider<"openai-completions"> = {
				id: physical.provider,
				name: physical.name,
				auth: { apiKey: { name: "Test", resolve: async () => ({ auth: { apiKey: "test" } }) } },
				getModels: () => [physical],
				stream,
				streamSimple,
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
