// [fork:privacy-hardening] Stub product telemetry and remove hardcoded PostHog defaults.
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { type TelemetryOwner } from "./Identify.ts";

const TelemetryEnvConfig = Config.all({
  // [fork:privacy-hardening] Remove hardcoded PostHog key and ingest host defaults.
  posthogKey: Config.String("T3CODE_POSTHOG_KEY").pipe(Config.withDefault("")),
  posthogHost: Config.String("T3CODE_POSTHOG_HOST").pipe(Config.withDefault("")),
  enabled: Config.Boolean("T3CODE_TELEMETRY_ENABLED").pipe(Config.option),
  flushBatchSize: Config.Number("T3CODE_TELEMETRY_FLUSH_BATCH_SIZE").pipe(Config.withDefault(20)),
  maxBufferedEvents: Config.Number("T3CODE_TELEMETRY_MAX_BUFFERED_EVENTS").pipe(
    Config.withDefault(1_000),
  ),
  wslDistroName: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
});

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    /** Whether the event was queued to send; false when telemetry is off. */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
      options?: { readonly anonymous?: boolean },
    ) => Effect.Effect<boolean>;

    readonly flush: Effect.Effect<void>;

    /**
     * Records `install.owner_observed` for each owner of this install that the
     * server read itself or a connecting client reported. Each owner is sent once
     * per server process, so reconnects and repeated reads are free.
     */
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
  }
>()("t3/telemetry/AnalyticsService") {}

// [fork:privacy-hardening] Hard-disable AnalyticsService without background timers, HTTP flush, or shutdown requests.
/** @public */
export const make = Effect.sync(() => {
  void TelemetryEnvConfig;
  return AnalyticsService.of({
    record: Effect.fn("AnalyticsService.record")(() => Effect.succeed(false)),
    flush: Effect.void,
    recordOwners: Effect.fn("AnalyticsService.recordOwners")(() => Effect.void),
  });
});

export const layer = Layer.effect(AnalyticsService, make);
