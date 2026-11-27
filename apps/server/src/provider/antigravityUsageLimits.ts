import type { AntigravitySettings, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

/** Kept exported for optional cliproxyApi compatibility; not used by local Antigravity usage probing. */
export function antigravityUserAgent(platform: NodeJS.Platform, architecture: NodeJS.Architecture) {
  return `antigravity/hub/2.24.0 (aidev_client; os_type=${platform}; arch=${architecture}; cl=963137146)`;
}

const SUMMARY_WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

const UserInfo = Schema.Struct({ id: Schema.NonEmptyString });
const Quota = Schema.Struct({
  remainingFraction: Schema.optional(Schema.Number),
  resetTime: Schema.optional(Schema.String),
});
const Bucket = Schema.Struct({
  ...Quota.fields,
  bucketId: Schema.NonEmptyString,
  window: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});
const Summary = Schema.Struct({
  groups: Schema.optional(
    Schema.Array(
      Schema.Struct({
        displayName: Schema.optional(Schema.String),
        buckets: Schema.optional(Schema.Array(Bucket)),
      }),
    ),
  ),
  buckets: Schema.optional(Schema.Array(Bucket)),
});

const CliUsageBucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});

const CliUsageGroup = Schema.Struct({
  name: Schema.optional(Schema.String),
  buckets: Schema.optional(Schema.Array(CliUsageBucket)),
});

const CliUsageJsonOutput = Schema.Struct({
  status: Schema.optional(Schema.String),
  response: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      data: Schema.optional(
        Schema.Struct({
          groups: Schema.optional(Schema.Array(CliUsageGroup)),
          buckets: Schema.optional(Schema.Array(CliUsageBucket)),
        }),
      ),
    }),
  ),
});

const decodeUserInfo = Schema.decodeUnknownEffect(UserInfo);
const decodeSummary = Schema.decodeUnknownEffect(Summary);
const decodeCliUsageJson = Schema.decodeUnknownEffect(Schema.fromJsonString(CliUsageJsonOutput));

function iso(value: string | undefined): string | undefined {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

function quotaWindow(
  id: string,
  label: string,
  quota: typeof Quota.Type,
  kind: ServerProviderUsageWindow["kind"] = "other",
  windowDurationMins?: number,
): ServerProviderUsageWindow | undefined {
  if (quota.remainingFraction === undefined || !Number.isFinite(quota.remainingFraction)) {
    return undefined;
  }
  const resetsAt = iso(quota.resetTime);
  return {
    id,
    label,
    kind,
    usedPercent: (1 - Math.max(0, Math.min(1, quota.remainingFraction))) * 100,
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
  };
}

function summaryResetTime(
  bucket: typeof Bucket.Type,
  windowDurationMins: number | undefined,
  requestedAt: number,
): string | undefined {
  // Untouched summary buckets report a rolling full-window reset.
  const untouched =
    bucket.remainingFraction === 1 &&
    bucket.description === undefined &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(bucket.resetTime ?? "") - requestedAt - windowDurationMins * 60_000) <=
      60_000;
  return untouched ? undefined : bucket.resetTime;
}

const sha256 = Effect.fnUntraced(function* (text: string) {
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(text),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
});

/** Keys an account by its Google ID, which matches across machines and hubs; refresh tokens do not. */
export const antigravityAccountFingerprint = (userInfo: unknown) =>
  decodeUserInfo(userInfo).pipe(Effect.flatMap((info) => sha256(`google-account\0${info.id}`)));

/** Windows from a `retrieveUserQuotaSummary` answer requested at `requestedAt`. */
export const antigravitySummaryWindows = (response: unknown, requestedAt: number) =>
  decodeSummary(response).pipe(Effect.map((summary) => summaryWindows(summary, requestedAt)));

function summaryWindows(summary: typeof Summary.Type, requestedAt: number) {
  const windows = new Map<string, ServerProviderUsageWindow>();
  const groups = summary.groups?.some((group) => group.buckets?.length)
    ? summary.groups
    : [{ buckets: summary.buckets }];
  for (const group of groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled) continue;
      // Argon and Carbon are metered separately from the default Gemini buckets.
      const family = bucket.bucketId.startsWith("gemini-argon-")
        ? group.displayName?.trim() || "Gemini Argon"
        : bucket.bucketId.startsWith("gemini-carbon-")
          ? group.displayName?.trim() || "Gemini Carbon"
          : bucket.bucketId.startsWith("gemini-")
            ? "Gemini"
            : bucket.bucketId.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.displayName?.trim() || bucket.bucketId;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = SUMMARY_WINDOW_MINS.get(bucket.window ?? "");
      const window = quotaWindow(
        bucket.bucketId,
        `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.displayName?.trim() || "Quota"}`,
        { ...bucket, resetTime: summaryResetTime(bucket, windowDurationMins, requestedAt) },
        weekly ? "weekly" : session ? "session" : "other",
        windowDurationMins,
      );
      if (window) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

function normalizeCliBucket(bucket: typeof CliUsageBucket.Type): typeof Bucket.Type {
  return {
    bucketId: bucket.id,
    ...(bucket.name === undefined ? {} : { displayName: bucket.name }),
    ...(bucket.description === undefined ? {} : { description: bucket.description }),
    ...(bucket.window === undefined ? {} : { window: bucket.window }),
    ...(bucket.remaining_fraction === undefined
      ? {}
      : { remainingFraction: bucket.remaining_fraction }),
    ...(bucket.reset_time === undefined ? {} : { resetTime: bucket.reset_time }),
    ...(bucket.disabled === undefined ? {} : { disabled: bucket.disabled }),
  };
}

function parsePlainTextResetTime(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (iso(trimmed)) return trimmed;
  // Plain text output uses e.g. "2026-12-01 01:58 UTC"
  const utcMatch = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s+UTC$/iu.exec(trimmed);
  if (utcMatch) {
    return `${utcMatch[1]}T${utcMatch[2]}:${utcMatch[3] ?? "00"}Z`;
  }
  return undefined;
}

function slugifyPart(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function parsePlainTextUsageWindows(text: string, requestedAt: number): ServerProviderUsageWindow[] {
  const buckets: Array<{ displayName: string; bucket: typeof Bucket.Type }> = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || /^quota:?$/iu.test(line)) continue;
    const parts = line.includes("\t")
      ? line.split("\t").map((part) => part.trim())
      : line.split(/\s{2,}/u).map((part) => part.trim());
    if (parts.length < 3) continue;
    const [groupName, limitLabel, percentText, resetText] = parts;
    if (!groupName || !limitLabel || !percentText) continue;
    const pctMatch = /^(\d+(?:\.\d+)?)%$/u.exec(percentText);
    if (!pctMatch) continue;
    const remainingFraction = Number(pctMatch[1]) / 100;
    const lowerLabel = limitLabel.toLowerCase();
    const windowKind = lowerLabel.includes("weekly")
      ? "weekly"
      : lowerLabel.includes("five hour") || lowerLabel.includes("5-hour") || lowerLabel.includes("5h")
        ? "5h"
        : undefined;
    const familyPrefix = groupName.toLowerCase().includes("claude")
      ? "3p"
      : groupName.toLowerCase().includes("gemini")
        ? "gemini"
        : slugifyPart(groupName);
    const bucketId = `${familyPrefix}-${windowKind ?? slugifyPart(limitLabel)}`;
    const resetTime = parsePlainTextResetTime(resetText);
    buckets.push({
      displayName: groupName,
      bucket: {
        bucketId,
        displayName: limitLabel,
        ...(windowKind ? { window: windowKind } : {}),
        remainingFraction,
        ...(resetTime ? { resetTime } : {}),
      },
    });
  }
  if (buckets.length === 0) return [];
  return summaryWindows(
    {
      groups: buckets.map(({ displayName, bucket }) => ({
        displayName,
        buckets: [bucket],
      })),
    },
    requestedAt,
  );
}

// [fork:privacy-hardening] Parse quota windows directly from `agy -p /usage --output-format json` (with plain-text fallback).
export const parseAntigravityCliUsageOutput = (
  stdout: string,
  requestedAt: number,
): Effect.Effect<ServerProviderUsageWindow[]> =>
  decodeCliUsageJson(stdout.trim()).pipe(
    Effect.map((parsed) => {
      const data = parsed.command?.data;
      if (data) {
        const normalized: typeof Summary.Type = {
          ...(data.groups
            ? {
                groups: data.groups.map((group) => ({
                  ...(group.name === undefined ? {} : { displayName: group.name }),
                  ...(group.buckets
                    ? { buckets: group.buckets.map(normalizeCliBucket) }
                    : {}),
                })),
              }
            : {}),
          ...(data.buckets ? { buckets: data.buckets.map(normalizeCliBucket) } : {}),
        };
        const windows = summaryWindows(normalized, requestedAt);
        if (windows.length > 0) return windows;
      }
      return parsed.response ? parsePlainTextUsageWindows(parsed.response, requestedAt) : [];
    }),
    Effect.orElseSucceed(() => parsePlainTextUsageWindows(stdout, requestedAt)),
  );

export const ANTIGRAVITY_CLI_USAGE_ARGS = [
  "-p",
  "/usage",
  "--output-format",
  "json",
  "--print-timeout",
  "15s",
] as const;

// [fork:privacy-hardening] Query Antigravity quota via local `agy -p /usage` CLI instead of reading local tokens/keyring or spoofing antigravity/hub UA against v1internal.
export const makeAntigravityUsageProbe = <E>(input: {
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly runUsageCommand: Effect.Effect<string, E>;
}) => {
  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    const requestedAt = yield* Clock.currentTimeMillis;
    const stdout = yield* input.runUsageCommand;
    const windows = yield* parseAntigravityCliUsageOutput(stdout, requestedAt);
    if (windows.length === 0) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity /usage did not return usable quota information.",
      });
    }
    return makeUsageLimits({ checkedAt, windows });
  });

  const probe = read.pipe(
    Effect.timeout("30 seconds"),
    Effect.catch(() =>
      Effect.gen(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message: "Could not read Antigravity limits via /usage. Refresh provider status to retry.",
        });
      }),
    ),
  );

  return Effect.succeed({
    probe,
    clear: Effect.void,
  });
};
