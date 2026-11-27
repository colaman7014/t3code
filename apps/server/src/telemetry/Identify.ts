import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * Who an install belongs to, from strongest to weakest. `connect` is the T3
 * Connect account. `device` is a client device that connected.
 */
export const TelemetryOwnerSource = Schema.Literals(["connect", "device"]);
export type TelemetryOwnerSource = typeof TelemetryOwnerSource.Type;

export interface TelemetryOwner {
  readonly source: TelemetryOwnerSource;
  /** `hashTelemetryId` of the source's raw id. */
  readonly ownerId: string;
}

/**
 * `distinctId` and `installId` are stubbed to `null` so no persistent anonymous
 * identity file is created or read.
 */
// [fork:privacy-hardening] Hard-disable persistent anonymous telemetry identity generation.
export const getTelemetryIdentity: Effect.Effect<{
  readonly distinctId: string | null;
  readonly installId: string | null;
}> = Effect.succeed<{
  readonly distinctId: string | null;
  readonly installId: string | null;
}>({ distinctId: null, installId: null }).pipe(Effect.withSpan("getTelemetryIdentity"));

/**
 * The owner list is always empty so linked Connect user IDs are never read or hashed.
 */
// [fork:privacy-hardening] Hard-disable server owner identity reporting.
export const getServerOwners: Effect.Effect<Array<TelemetryOwner>> = Effect.succeed<
  Array<TelemetryOwner>
>([]).pipe(Effect.withSpan("getServerOwners"));
