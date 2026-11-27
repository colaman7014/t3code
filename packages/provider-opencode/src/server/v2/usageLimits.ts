// [fork:privacy-hardening] Disable OpenCode server /api/experimental/usage/limits probing.
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

/** Undefined alone permits the legacy credential reader; null data is authoritative. */
export const readServerUsageLimits = Effect.fn("OpenCode2Client.usageLimits")(function* (
  _directory: string | undefined,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
});
