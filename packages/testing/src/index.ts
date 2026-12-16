export const VERSION = "0.3.0";

export {
    assertConverges,
    ConvergenceError,
    createChaosHarness,
    type ChaosContext,
    type ChaosEngine,
    type ChaosFaults,
    type ChaosHarness,
    type ChaosOptions,
    type ChaosOutcome,
    type ChaosReport,
    type ChaosReproduction,
    type ChaosTarget,
    type ConvergenceFailureKind,
} from "./chaos/harness.js";
export { SimulatedCrashError } from "./chaos/chaos-storage.js";
export { canonicalize } from "./chaos/canonical.js";
export {
    runStorageConformanceSuite,
    storageConformanceCases,
    type ConformanceCase,
    type ConformanceCaseOptions,
    type ConformanceClock,
    type ConformanceContext,
    type ConformanceFactory,
    type ConformanceOptions,
    type ConformanceRunner,
    type ConformanceSubject,
} from "./conformance/suite.js";
