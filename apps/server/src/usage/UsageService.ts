// [fork:privacy-hardening] Stub UsageService to disable transcript scanning, Cursor account usage, and remote pricing fetches.
import {
  USAGE_CONTRACT_VERSION,
  type UsagePricing,
  type UsageSummary,
  type UsageSummaryInput,
  UsageReadError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class UsageService extends Context.Service<
  UsageService,
  {
    readonly readSummary: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError>;
    readonly refreshRates: Effect.Effect<UsagePricing>;
  }
>()("t3/usage/UsageService") {}

const DISABLED_PRICING: UsagePricing = {
  status: "unavailable",
  source: "",
  fetchedAt: null,
  knownModels: 0,
};

export const make = Effect.sync(() => {
  const readSummary = Effect.fn("UsageService.readSummary")(function* (input: UsageSummaryInput) {
    const readAt = DateTime.formatIso(yield* DateTime.now);
    return {
      contractVersion: USAGE_CONTRACT_VERSION,
      readAt,
      timeZone: input.timeZone,
      sinceDay: input.sinceDay,
      untilDay: input.untilDay,
      buckets: [],
      sources: [],
      pricing: DISABLED_PRICING,
      scanDurationMs: 0,
      ...(input.modelFilter === undefined ? {} : { modelFilter: input.modelFilter }),
    } satisfies UsageSummary;
  });

  const refreshRates = Effect.succeed(DISABLED_PRICING);
  const awaitPersisted = Effect.void;

  return { readSummary, refreshRates, awaitPersisted } as const;
});

export const layer = Layer.effect(UsageService, make);
