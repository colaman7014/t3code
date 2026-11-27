// [fork:privacy-hardening] Assert UsageService stays a strict no-op without transcript scans or remote pricing fetches.
import { assert, it } from "@effect/vitest";
import { USAGE_CONTRACT_VERSION, UsageSummaryInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as UsageService from "./UsageService.ts";

const decodeInput = Schema.decodeUnknownSync(UsageSummaryInput);

it.effect("readSummary returns an empty summary and refreshRates returns unavailable pricing", () =>
  Effect.gen(function* () {
    const usage = yield* UsageService.UsageService;
    const summary = yield* usage.readSummary(
      decodeInput({
        timeZone: "UTC",
        sinceDay: "2026-11-01",
        untilDay: "2026-11-27",
      }),
    );

    assert.equal(summary.contractVersion, USAGE_CONTRACT_VERSION);
    assert.equal(summary.timeZone, "UTC");
    assert.equal(summary.sinceDay, "2026-11-01");
    assert.equal(summary.untilDay, "2026-11-27");
    assert.equal(summary.modelFilter, undefined);
    assert.deepEqual(summary.buckets, []);
    assert.deepEqual(summary.sources, []);
    assert.deepEqual(summary.pricing, {
      status: "unavailable",
      source: "",
      fetchedAt: null,
      knownModels: 0,
    });
    assert.equal(summary.scanDurationMs, 0);

    const pricing = yield* usage.refreshRates;
    assert.deepEqual(pricing, {
      status: "unavailable",
      source: "",
      fetchedAt: null,
      knownModels: 0,
    });
  }).pipe(Effect.provide(UsageService.layer)),
);
