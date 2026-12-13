import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { VIRTUAL_MODEL_STATE_ENTRY } from "../src/core/virtual-models.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

async function setup(
	options: { canWarmCache?: () => boolean; extension?: ExtensionFactory } = { canWarmCache: () => true },
) {
	const runtime = getModelRuntime(await createInMemoryModelRegistry(AuthStorage.inMemory()));
	const auth = { apiKey: "initial" };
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
	faux.setResponses([fauxAssistantMessage("ok"), fauxAssistantMessage("warm"), fauxAssistantMessage("next")]);
	const stream = vi.fn(faux.provider.streamSimple);
	runtime.registerNativeProvider({
		...faux.provider,
		auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: { ...auth } }) } },
		streamSimple: stream,
	});
	const route = vi.fn(() => ({ model: target, thinkingLevel: "high" as const, canWarmCache: options.canWarmCache }));
	runtime.registerVirtualModel({
		provider: "router",
		id: "auto",
		name: "Auto",
		thinkingLevels: ["off", "low"],
		route,
	});
	await runtime.refresh({ allowNetwork: false });
	const selected = runtime.getModel("router", "auto")!;
	const sessionManager = SessionManager.inMemory();
	const { session } = await createAgentSession({
		model: selected,
		thinkingLevel: "off",
		modelRuntime: runtime,
		sessionManager,
		resourceLoader: createTestResourceLoader({
			extensionsResult: await createTestExtensionsResult(options.extension ? [options.extension] : []),
		}),
		settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
	});
	onTestFinished(() => session.dispose());
	vi.useFakeTimers();
	await session.prompt("test ".repeat(500));
	expect(stream).toHaveBeenCalledTimes(1);
	return { session, sessionManager, runtime, target, selected, route, stream, auth };
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe("cache warming for virtual models", () => {
	// earendil-works/pi#10536
	it("warms the physical request without routing again or changing the selection", async () => {
		const { session, sessionManager, target, selected, route, stream, auth } = await setup();
		expect(session.cacheWarmingStatus).toMatchObject({ state: "scheduled", nextWarmAt: Date.now() + 270_000 });
		await vi.advanceTimersByTimeAsync(269_999);
		expect(stream).toHaveBeenCalledTimes(1);
		expect(stream.mock.calls[0][2]?.apiKey).toBe("initial");
		auth.apiKey = "refreshed";
		await vi.advanceTimersByTimeAsync(1);
		expect(stream).toHaveBeenCalledTimes(2);
		expect(route).toHaveBeenCalledTimes(1);
		expect(session.model).toBe(selected);
		const [model, context, options] = stream.mock.calls[1];
		expect(model).toEqual(target);
		expect(context).toEqual(stream.mock.calls[0][1]);
		expect(options).toMatchObject({
			apiKey: "refreshed",
			sessionId: session.sessionId,
			reasoning: "high",
			maxTokens: 1,
			maxRetries: 0,
			disableContinuation: true,
		});
		expect(sessionManager.getEntries().filter((entry) => entry.type === "usage")).toMatchObject([
			{ kind: "cache_warm", provider: target.provider, model: target.id },
		]);
		await session.prompt("continue");
		expect(route).toHaveBeenCalledTimes(2);
		expect(stream).toHaveBeenCalledTimes(3);
		expect(stream.mock.calls[2][2]?.disableContinuation).not.toBe(true);
		expect(session.messages.filter((message) => message.role === "assistant")).toHaveLength(2);
	});

	it("does not turn a routed prompt into a direct warm when the user selects the target", async () => {
		const { session, target, stream } = await setup();
		await vi.advanceTimersByTimeAsync(269_999);
		await session.setModel(target);
		await vi.advanceTimersByTimeAsync(1);
		expect(stream).toHaveBeenCalledTimes(1);
	});

	it("does not retain an API key supplied by the agent for replay", async () => {
		const { session, stream } = await setup();
		session.agent.getApiKey = () => "request-only";
		await session.prompt("next turn");
		await vi.advanceTimersByTimeAsync(270_000);
		expect(stream).toHaveBeenCalledTimes(2);
	});

	it("never warms an unconfirmed route, even after selecting the same physical model", async () => {
		const { session, stream, target } = await setup({});
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
		await session.setModel(target);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(stream).toHaveBeenCalledTimes(1);
	});

	it.each(["expired", "exception", "decision", "headers"])("rechecks the route: %s", async (when) => {
		let valid = true;
		const decide = vi.fn(() => {
			if (when === "decision") valid = false;
		});
		const { session, stream } = await setup({
			canWarmCache() {
				if (when === "exception" && !valid) throw new Error("unavailable");
				return valid;
			},
			extension(pi) {
				pi.on("cache_warming_decision", decide);
				pi.on("before_provider_headers", () => {
					if (when === "headers" && decide.mock.calls.length) valid = false;
				});
			},
		});
		expect(session.cacheWarmingStatus?.state).toBe("scheduled");
		if (when === "expired" || when === "exception") valid = false;
		await vi.advanceTimersByTimeAsync(270_000);
		expect(decide).toHaveBeenCalledTimes(when === "decision" || when === "headers" ? 1 : 0);
		expect(stream).toHaveBeenCalledTimes(1);
		expect(session.cacheWarmingStatus?.state).toBe("inactive");
	});

	type Fixture = Awaited<ReturnType<typeof setup>>;
	it.each<[string, (fixture: Fixture) => void]>([
		["session", ({ sessionManager }) => sessionManager.newSession()],
		["prefix", ({ session }) => session.agent.state.messages.shift()],
		["last reply", ({ session }) => session.agent.state.messages.pop()],
		["thinking level", ({ session }) => session.setThinkingLevel("low")],
		["saved level", ({ session }) => session.settingsManager.setModelThinkingLevel("faux", "physical", "low")],
		[
			"transport",
			({ session }) => {
				session.agent.transport = "sse";
			},
		],
		[
			"destination",
			({ session }) => session.agent.state.messages.push(fauxAssistantMessage("different destination")),
		],
		["router", ({ runtime, selected }) => runtime.unregisterVirtualModel(selected.provider, selected.id)],
		[
			"route state",
			({ sessionManager, selected }) =>
				sessionManager.appendCustomEntry(VIRTUAL_MODEL_STATE_ENTRY, {
					provider: selected.provider,
					modelId: selected.id,
					state: "new",
				}),
		],
		["retention", () => vi.stubEnv("PI_CACHE_RETENTION", "long")],
		["warming mode", ({ session }) => session.setCacheWarmingMode("off")],
	])("rejects a change of %s", async (_name, change) => {
		const fixture = await setup();
		change(fixture);
		await vi.advanceTimersByTimeAsync(270_000);
		expect(fixture.stream).toHaveBeenCalledTimes(1);
	});
});
