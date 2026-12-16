export type TelemetryAttributes = Readonly<Record<string, string | number | boolean>>;

/** Minimal metrics sink; adapt it to OpenTelemetry, StatsD, etc. */
export interface TelemetrySink {
    counter(name: string, value?: number, attributes?: TelemetryAttributes): void;
    histogram(name: string, value: number, attributes?: TelemetryAttributes): void;
}

export const noopTelemetry: TelemetrySink = Object.freeze({
    counter: () => undefined,
    histogram: () => undefined,
});
