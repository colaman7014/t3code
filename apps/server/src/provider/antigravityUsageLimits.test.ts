import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  makeAntigravityUsageProbe,
  parseAntigravityCliUsageOutput,
} from "./antigravityUsageLimits.ts";

const sampleCliJsonOutput = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t83%\t2026-12-01T01:58:29Z\n" +
    "Gemini Models\tFive Hour Limit Remaining\t46%\t2026-11-25T10:26:15Z\n" +
    "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-02T08:00:56Z\n" +
    "Claude and GPT models\tFive Hour Limit Remaining\t100%\t2026-11-25T13:00:56Z\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.83,
              reset_time: "2026-12-01T01:58:29Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.46,
              reset_time: "2026-11-25T10:26:15Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "2026-12-02T08:00:56Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "2026-11-25T13:00:56Z",
            },
          ],
        },
      ],
    },
  },
});

describe("antigravityUsageLimits (fork /usage CLI probe)", () => {
  it.effect("parses structured JSON output from agy -p /usage --output-format json", () =>
    Effect.gen(function* () {
      const requestedAt = Date.parse("2026-11-25T08:00:56Z");
      yield* TestClock.setTime(requestedAt);

      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        runUsageCommand: Effect.succeed(sampleCliJsonOutput),
      });

      const limits = yield* probe.probe;
      expect(limits.unavailable).toBeUndefined();
      expect(limits.checkedAt).toBe(DateTime.formatIso(DateTime.makeUnsafe(requestedAt)));
      expect(limits.windows).toHaveLength(4);
      expect(limits.windows).toEqual(
        expect.arrayContaining([
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            kind: "weekly",
            usedPercent: expect.closeTo(17, 5),
            resetsAt: "2026-12-01T01:58:29.000Z",
            windowDurationMins: 7 * 24 * 60,
          },
          {
            id: "gemini-5h",
            label: "Gemini · 5-hour",
            kind: "session",
            usedPercent: expect.closeTo(54, 5),
            resetsAt: "2026-11-25T10:26:15.000Z",
            windowDurationMins: 5 * 60,
          },
          // Untouched 100% buckets with rolling full-window reset omit resetsAt
          {
            id: "3p-weekly",
            label: "Claude & GPT (shared) · Weekly",
            kind: "weekly",
            usedPercent: 0,
            windowDurationMins: 7 * 24 * 60,
          },
          {
            id: "3p-5h",
            label: "Claude & GPT (shared) · 5-hour",
            kind: "session",
            usedPercent: 0,
            windowDurationMins: 5 * 60,
          },
        ]),
      );
    }),
  );

  it.effect("falls back to plain-text agy -p /usage table output when JSON is absent", () =>
    Effect.gen(function* () {
      const requestedAt = Date.parse("2026-11-25T08:00:00Z");
      const plainText = [
        "Quota:",
        "Gemini Models          Weekly Limit Remaining     83%   2026-12-01 01:58 UTC",
        "Gemini Models          Five Hour Limit Remaining  47%   2026-11-25 10:26 UTC",
        "Claude and GPT models  Weekly Limit Remaining     100%  2026-12-02 08:00 UTC",
      ].join("\n");

      const windows = yield* parseAntigravityCliUsageOutput(plainText, requestedAt);
      expect(windows).toEqual([
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          kind: "weekly",
          usedPercent: expect.closeTo(17, 5),
          resetsAt: "2026-12-01T01:58:00.000Z",
          windowDurationMins: 7 * 24 * 60,
        },
        {
          id: "gemini-5h",
          label: "Gemini · 5-hour",
          kind: "session",
          usedPercent: expect.closeTo(53, 5),
          resetsAt: "2026-11-25T10:26:00.000Z",
          windowDurationMins: 5 * 60,
        },
        {
          id: "3p-weekly",
          label: "Claude & GPT (shared) · Weekly",
          kind: "weekly",
          usedPercent: 0,
          windowDurationMins: 7 * 24 * 60,
        },
      ]);
    }),
  );

  it.effect("returns unsupported without running CLI for non-OAuth auth methods", () =>
    Effect.gen(function* () {
      let called = false;
      const probe = yield* makeAntigravityUsageProbe({
        authMethod: "gemini-api-key",
        runUsageCommand: Effect.sync(() => {
          called = true;
          return sampleCliJsonOutput;
        }),
      });

      const limits = yield* probe.probe;
      expect(called).toBe(false);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }),
  );

  it.effect("returns probeFailed when agy /usage fails or produces empty output", () =>
    Effect.gen(function* () {
      const failingProbe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-business",
        runUsageCommand: Effect.fail("agy exited with code 1"),
      });
      const failed = yield* failingProbe.probe;
      expect(failed.unavailable?.reason).toBe("probeFailed");

      const emptyProbe = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        runUsageCommand: Effect.succeed(""),
      });
      const empty = yield* emptyProbe.probe;
      expect(empty.unavailable?.reason).toBe("probeFailed");
    }),
  );
});
