// [fork:privacy-hardening] Assert UsageLimitSources stays a strict no-op without polling or HTTP requests.
import { assert, it } from "@effect/vitest";
import { UsageLimitSourceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as UsageLimitSources from "./UsageLimitSources.ts";

it.effect("returns empty sources, no-op refresh, and rejects consumeResetCredit", () =>
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources.UsageLimitSources;
    assert.deepEqual(yield* sources.current, []);
    assert.deepEqual(yield* sources.streamChanges.pipe(Stream.take(1), Stream.runCollect), [[]]);
    yield* sources.refresh;

    const result = yield* sources
      .consumeResetCredit({
        sourceId: UsageLimitSourceId.make("source-1"),
        accountId: "account-1",
        creditId: "credit-1",
      })
      .pipe(Effect.result);
    assert.equal(result._tag, "Failure");
  }).pipe(Effect.provide(UsageLimitSources.layer)),
);

it.effect("UsageLimitResetFallback layerResetFallback always returns null", () =>
  Effect.gen(function* () {
    const fallback = yield* UsageLimitSources.UsageLimitResetFallback;
    assert.equal(yield* fallback.resetAt("claude", "https://example.invalid", null), null);
  }).pipe(
    Effect.provide(
      UsageLimitSources.layerResetFallback.pipe(Layer.provide(UsageLimitSources.layer)),
    ),
  ),
);
