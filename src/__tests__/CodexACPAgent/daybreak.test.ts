import {describe, expect, it, vi} from "vitest";
import {
    createDaybreakConfigOption,
    DAYBREAK_CONFIG_ID,
    DAYBREAK_OFF,
    DAYBREAK_ON,
    daybreakAccessProgram,
} from "../../Daybreak";
import {ModelId} from "../../ModelId";
import {createTestModel} from "../acp-test-utils";
import {
    codexResponse,
    connectSession,
    createThread,
    cwd,
    itemStarted,
    sessionId,
    turnCompleted,
    turnStarted,
    userMessageItem,
} from "./v2-prompt-harness";

const accessPrograms = {
    cyber: ["standard", "daybreakBlue"] as const,
    daybreakAvailability: "available" as const,
};
const eligibleModel = createTestModel({availableAccessPrograms: {
    cyber: [...accessPrograms.cyber],
    daybreakAvailability: accessPrograms.daybreakAvailability,
}});

describe("Daybreak access-program selection", () => {
    it.each([
        {enabled: undefined, programs: [], expected: undefined},
        {enabled: false, programs: [], expected: "standard"},
        {enabled: true, programs: ["daybreakBlue" as const], expected: "daybreakBlue"},
        {
            enabled: true,
            programs: ["daybreakBlue" as const, "daybreakRed" as const],
            expected: "daybreakRed",
        },
    ])("selects $expected with enabled=$enabled", ({enabled, programs, expected}) => {
        expect(daybreakAccessProgram(
            enabled,
            createTestModel({availableAccessPrograms: {
                cyber: programs,
                daybreakAvailability: "available",
            }}),
        )).toBe(expected);
    });

    it("rejects enabling Daybreak without advertised access", () => {
        expect(() => daybreakAccessProgram(true, createTestModel({availableAccessPrograms: null})))
            .toThrow("Daybreak is unavailable");
    });

    it("represents the unset state as Off in the ACP UI option", () => {
        expect(createDaybreakConfigOption(undefined)).toMatchObject({
            id: DAYBREAK_CONFIG_ID,
            type: "select",
            currentValue: DAYBREAK_OFF,
        });
    });
});

describe.each([1, 2] as const)("ACP v%s Daybreak support", version => {
    it.each([true, false])("advertises Daybreak only when access is available (eligible: %s)", async eligible => {
        const h = await connectSession(version, {codexResponses: {
            "model/list": async () => ({
                data: [createTestModel({
                    id: "gpt-5",
                    availableAccessPrograms: eligible ? {
                        cyber: [...accessPrograms.cyber],
                        daybreakAvailability: accessPrograms.daybreakAvailability,
                    } : null,
                })],
                nextCursor: null,
            }),
        }});
        try {
            const commandNames = h.wireMessages.flatMap(frame => {
                if ("result" in frame) {
                    return ((frame.result as {availableCommands?: Array<{name: string}>})?.availableCommands ?? [])
                        .map(command => command.name);
                }
                if ("method" in frame && frame.method === "session/update") {
                    const update = (frame.params as {update: {availableCommands?: Array<{name: string}>}}).update;
                    return (update.availableCommands ?? []).map(command => command.name);
                }
                return [];
            });
            expect(commandNames.includes("daybreak")).toBe(eligible);
            // @ts-expect-error - exercise the exact config options emitted by this session.
            const option = h.agent.createSessionConfigOptions(h.agent.getSessionState(sessionId))
                .find(candidate => candidate.id === DAYBREAK_CONFIG_ID);
            expect(option).toEqual(eligible ? createDaybreakConfigOption(undefined) : undefined);
        } finally {
            h.connection.close();
        }
    });

    it("saves slash-command toggles without starting a model turn", async () => {
        const h = await connectSession(version);
        try {
            const state = h.agent.getSessionState(sessionId);
            state.availableModels = [createTestModel({
                ...eligibleModel,
                id: ModelId.fromString(state.currentModelId).model,
            })];
            const writes: unknown[] = [];
            h.setCodexResponse("thread/metadata/update", async params => {writes.push(params); return {};});
            for (const [index, enabled] of [true, false].entries()) {
                await h.sendPrompt([{type: "text", text: "/daybreak"}]);
                await h.promptRunFinished(index);
                expect(state.daybreakEnabled).toBe(enabled);
            }
            expect(writes).toEqual([
                {threadId: sessionId, daybreakEnabled: true},
                {threadId: sessionId, daybreakEnabled: false},
            ]);
            expect(h.turnStartParams).toEqual([]);
        } finally {
            h.connection.close();
        }
    });

    it("can be toggled through the native session config option", async () => {
        const h = await connectSession(version);
        try {
            const state = h.agent.getSessionState(sessionId);
            state.availableModels = [createTestModel({
                ...eligibleModel,
                id: ModelId.fromString(state.currentModelId).model,
            })];
            const writes: unknown[] = [];
            h.setCodexResponse("thread/metadata/update", async params => {writes.push(params); return {};});

            const on = await h.request("session/set_config_option", {
                sessionId,
                configId: DAYBREAK_CONFIG_ID,
                value: DAYBREAK_ON,
                ...(version === 2 ? {type: "id"} : {}),
            });
            expect(on.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_ON,
            });
            expect(state.daybreakEnabled).toBe(true);

            const off = await h.request("session/set_config_option", {
                sessionId,
                configId: DAYBREAK_CONFIG_ID,
                value: DAYBREAK_OFF,
                ...(version === 2 ? {type: "id"} : {}),
            });
            expect(off.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_OFF,
            });
            expect(state.daybreakEnabled).toBe(false);
            expect(writes).toEqual([
                {threadId: sessionId, daybreakEnabled: true},
                {threadId: sessionId, daybreakEnabled: false},
            ]);
        } finally {
            h.connection.close();
        }
    });

    it.each([true, false])("sends the saved Daybreak choice to the next turn (enabled: %s)", async enabled => {
        const h = await connectSession(version);
        try {
            const state = h.agent.getSessionState(sessionId);
            state.daybreakEnabled = enabled;
            state.availableModels = [createTestModel({
                ...eligibleModel,
                id: ModelId.fromString(state.currentModelId).model,
            })];
            const response = h.sendPrompt([{type: "text", text: "Hello"}]);
            await vi.waitFor(() => expect(h.turnStartParams).toHaveLength(1));
            const params = h.turnStartParams[0]!;
            expect(params["cyberAccessProgram"]).toBe(enabled ? "daybreakBlue" : "standard");
            h.emit(turnStarted());
            h.emit(itemStarted(userMessageItem(
                typeof params["clientUserMessageId"] === "string" ? params["clientUserMessageId"] : null,
            )));
            h.emit(turnCompleted());
            await response;
            await h.promptRunFinished();
        } finally {
            h.connection.close();
        }
    });

    it("keeps the previous choice when saving fails", async () => {
        const h = await connectSession(version);
        try {
            const state = h.agent.getSessionState(sessionId);
            state.daybreakEnabled = true;
            h.setCodexResponse("thread/metadata/update", async () => {throw new Error("Cannot save Daybreak");});
            await expect(h.agent.setSessionConfigOption({
                sessionId,
                configId: DAYBREAK_CONFIG_ID,
                value: DAYBREAK_OFF,
            })).rejects.toThrow("Cannot save Daybreak");
            expect(state.daybreakEnabled).toBe(true);
        } finally {
            h.connection.close();
        }
    });

    it("previews saved Daybreak state and v2 /daybreak command in session/options", async () => {
        const h = await connectSession(version, {
            openSession: false,
            codexResponses: {
                "model/list": async () => ({
                    data: [createTestModel({
                        ...eligibleModel,
                        id: "gpt-5",
                    })],
                    nextCursor: null,
                }),
                "thread/read": async () => ({
                    thread: {
                        ...createThread(),
                        daybreakEnabled: true,
                    },
                }),
            },
        });
        try {
            const options = await h.request("session/options", {cwd, sessionId});
            expect(options.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_ON,
            });
            if (version === 2) {
                const commandNames = (options.availableCommands as Array<{name: string}>).map(c => c.name);
                expect(commandNames).toContain("daybreak");
            }
        } finally {
            h.connection.close();
        }
    });

    it("applies Daybreak from initial session/new configOptions and restores it on session/resume", async () => {
        const writes: unknown[] = [];
        const h = await connectSession(version, {
            openSession: false,
            codexResponses: {
                "model/list": async () => ({
                    data: [createTestModel({
                        ...eligibleModel,
                        id: "gpt-5",
                    })],
                    nextCursor: null,
                }),
                "thread/start": async () => ({
                    ...codexResponse("thread/start") as object,
                    model: "gpt-5",
                }),
                "thread/metadata/update": async params => {
                    writes.push(params);
                    return {};
                },
                "thread/read": async () => ({
                    thread: {
                        ...createThread(),
                        model: "gpt-5",
                        daybreakEnabled: true,
                    },
                }),
                "thread/resume": async () => ({
                    ...codexResponse("thread/resume") as object,
                    model: "gpt-5",
                    thread: {
                        ...createThread(),
                        model: "gpt-5",
                        daybreakEnabled: true,
                    },
                }),
            },
        });
        try {
            const created = await h.request("session/new", {
                cwd,
                mcpServers: [],
                configOptions: [{
                    configId: DAYBREAK_CONFIG_ID,
                    value: DAYBREAK_ON,
                    ...(version === 2 ? {type: "id"} : {}),
                }],
            });
            expect(created.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_ON,
            });
            expect(writes).toEqual([{threadId: sessionId, daybreakEnabled: true}]);
            expect(h.agent.getSessionState(sessionId).daybreakEnabled).toBe(true);

            const resumed = await h.request("session/resume", {
                sessionId,
                cwd,
                mcpServers: [],
            });
            expect(resumed.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_ON,
            });
            expect(h.agent.getSessionState(sessionId).daybreakEnabled).toBe(true);
        } finally {
            h.connection.close();
        }
    });

    it("keeps Daybreak in memory on ephemeral sessions without persisting metadata", async () => {
        const writes: unknown[] = [];
        const h = await connectSession(version, {
            openSession: false,
            codexResponses: {
                "model/list": async () => ({
                    data: [createTestModel({
                        ...eligibleModel,
                        id: "gpt-5",
                    })],
                    nextCursor: null,
                }),
                "thread/start": async params => ({
                    ...codexResponse("thread/start", params as {ephemeral?: boolean}) as object,
                    model: "gpt-5",
                }),
                "thread/metadata/update": async params => {
                    writes.push(params);
                    throw new Error("ephemeral thread does not support metadata updates");
                },
            },
        });
        try {
            const created = await h.request("session/new", {
                cwd,
                mcpServers: [],
                _meta: {codex: {ephemeral: true}},
                configOptions: [{
                    configId: DAYBREAK_CONFIG_ID,
                    value: DAYBREAK_ON,
                    ...(version === 2 ? {type: "id"} : {}),
                }],
            });
            expect(created.configOptions.find((option: {id?: string; configId?: string}) =>
                (option.id ?? option.configId) === DAYBREAK_CONFIG_ID)).toMatchObject({
                currentValue: DAYBREAK_ON,
            });
            expect(writes).toEqual([]);
            expect(h.agent.getSessionState(sessionId).daybreakEnabled).toBe(true);

            const response = h.sendPrompt([{type: "text", text: "Hello"}]);
            await vi.waitFor(() => expect(h.turnStartParams).toHaveLength(1));
            const params = h.turnStartParams[0]!;
            expect(params["cyberAccessProgram"]).toBe("daybreakBlue");
            h.emit(turnStarted());
            h.emit(itemStarted(userMessageItem(
                typeof params["clientUserMessageId"] === "string" ? params["clientUserMessageId"] : null,
            )));
            h.emit(turnCompleted());
            await response;
            await h.promptRunFinished();
        } finally {
            h.connection.close();
        }
    });
});
