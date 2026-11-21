import type {SessionConfigOption} from "@agentclientprotocol/sdk/unstable";
import {RequestError} from "@agentclientprotocol/sdk/unstable";
import type {CyberAccessProgram, Model, Thread} from "./app-server/v2";

export const DAYBREAK_CONFIG_ID = "daybreak";
export const DAYBREAK_ON = "on";
export const DAYBREAK_OFF = "off";

export type ThreadWithDaybreak = Thread & {daybreakEnabled?: boolean | null};

export function threadDaybreakMetadata(thread: ThreadWithDaybreak | null | undefined): {daybreakEnabled?: boolean} {
    return thread?.daybreakEnabled != null ? {daybreakEnabled: thread.daybreakEnabled} : {};
}

export function createDaybreakConfigOption(enabled: boolean | undefined): SessionConfigOption {
    return {
        id: DAYBREAK_CONFIG_ID,
        name: "Daybreak",
        description: "Expanded cybersecurity capabilities for eligible OpenAI models",
        category: "model_config",
        type: "select",
        currentValue: enabled === true ? DAYBREAK_ON : DAYBREAK_OFF,
        options: [
            {
                value: DAYBREAK_OFF,
                name: "Off",
                description: "Use the standard access program",
            },
            {
                value: DAYBREAK_ON,
                name: "On",
                description: "Use the highest eligible Daybreak access program",
            },
        ],
    };
}

export function daybreakAvailable(models: ReadonlyArray<Model>): boolean {
    return models.some(model => availableDaybreakAccessProgram(model) !== undefined);
}

export function daybreakAccessProgram(
    enabled: boolean | undefined,
    model: Model | undefined,
): CyberAccessProgram | undefined {
    if (enabled === undefined) return undefined;
    if (!enabled) return "standard";
    const program = availableDaybreakAccessProgram(model);
    if (program !== undefined) return program;
    throw RequestError.invalidRequest(
        undefined,
        "Daybreak is unavailable for the current model and account. Choose an eligible model or disable Daybreak.",
    );
}

export function availableDaybreakAccessProgram(model: Model | undefined): CyberAccessProgram | undefined {
    const programs = model?.availableAccessPrograms?.cyber ?? [];
    // Prefer the strongest program the model explicitly advertises. Some newer models
    // advertise only Blue even for Red-approved callers, so discovery remains authoritative.
    if (programs.includes("daybreakRed")) return "daybreakRed";
    if (programs.includes("daybreakBlue")) return "daybreakBlue";
    return undefined;
}
