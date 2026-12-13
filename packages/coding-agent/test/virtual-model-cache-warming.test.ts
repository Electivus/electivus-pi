import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestResourceLoader } from "./utilities.ts";

async function setup() {
	const runtime = getModelRuntime(await createInMemoryModelRegistry(AuthStorage.inMemory()));
	const faux = fauxProvider({
		models: [
			{
				id: "physical",
				reasoning: true,
				cost: { input: 1000, output: 1, cacheRead: 1, cacheWrite: 1000 },
			},
		],
	});
	const target = faux.models[0];
	target.promptCache = { short: 300 };
	faux.setResponses([fauxAssistantMessage("ok"), fauxAssistantMessage("warm")]);
	const stream = vi.fn(faux.provider.streamSimple);
	runtime.registerNativeProvider({ ...faux.provider, streamSimple: stream });
	const route = vi.fn(() => ({ model: target, thinkingLevel: "high" as const, canWarmCache: () => true }));
	runtime.registerVirtualModel({ provider: "router", id: "auto", name: "Auto", route });
	await runtime.refresh({ allowNetwork: false });
	const selected = runtime.getModel("router", "auto")!;
	const sessionManager = SessionManager.inMemory();
	const { session } = await createAgentSession({
		model: selected,
		modelRuntime: runtime,
		sessionManager,
		resourceLoader: createTestResourceLoader(),
		settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
	});
	onTestFinished(() => session.dispose());
	vi.useFakeTimers();
	await session.prompt("test ".repeat(500));
	expect(stream).toHaveBeenCalledTimes(1);
	return { session, sessionManager, target, selected, route, stream };
}

afterEach(() => vi.useRealTimers());

describe("cache warming for virtual models", () => {
	// earendil-works/pi#10536
	it("warms the physical request without routing again or changing the selection", async () => {
		const { session, sessionManager, target, selected, route, stream } = await setup();
		await vi.advanceTimersByTimeAsync(269_999);
		expect(stream).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(stream).toHaveBeenCalledTimes(2);
		expect(route).toHaveBeenCalledTimes(1);
		expect(session.model).toBe(selected);
		const [model, context, options] = stream.mock.calls[1];
		expect(model).toEqual(target);
		expect(context).toEqual(stream.mock.calls[0][1]);
		expect(options).toMatchObject({
			sessionId: session.sessionId,
			reasoning: "high",
			maxTokens: 1,
			maxRetries: 0,
			disableContinuation: true,
		});
		expect(sessionManager.getEntries().filter((entry) => entry.type === "usage")).toMatchObject([
			{ kind: "cache_warm", provider: target.provider, model: target.id },
		]);
	});

	it("does not turn a routed prompt into a direct warm when the user selects the target", async () => {
		const { session, target, stream } = await setup();
		await vi.advanceTimersByTimeAsync(269_999);
		await session.setModel(target);
		await vi.advanceTimersByTimeAsync(1);
		expect(stream).toHaveBeenCalledTimes(1);
	});
});
