import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopTelemetryCancelDesktopUpdate,
  DesktopTelemetryCommitDesktopUpdate,
  DesktopTelemetryRequestDesktopUpdate,
  DesktopUpdateStatusReport,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as DesktopState from "../app/DesktopState.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const FORK_DISABLED_REASON = "Automatic updates are disabled in this privacy-hardened fork.";

// Updater runPromise handlers need real microtasks between test-runtime fiber yields.
const settle = Effect.gen(function* () {
  for (let i = 0; i < 20; i += 1) {
    yield* Effect.yieldNow;
    yield* Effect.promise(() => Promise.resolve());
  }
});

const request = (requestId: string): DesktopTelemetryRequestDesktopUpdate => ({
  version: 1,
  type: "requestDesktopUpdate",
  requestId,
});

function runRemoteUpdatesTest(
  harness: ReturnType<typeof makeHarness>,
  body: (context: {
    readonly reports: DesktopUpdateStatusReport[];
    readonly requests: Queue.Queue<DesktopTelemetryRequestDesktopUpdate>;
    readonly commits: Queue.Queue<DesktopTelemetryCommitDesktopUpdate>;
    readonly cancellations: Queue.Queue<DesktopTelemetryCancelDesktopUpdate>;
  }) => Effect.Effect<void, never, DesktopUpdates.DesktopUpdates | DesktopState.DesktopState>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<DesktopTelemetryRequestDesktopUpdate>();
      const commits = yield* Queue.unbounded<DesktopTelemetryCommitDesktopUpdate>();
      const cancellations = yield* Queue.unbounded<DesktopTelemetryCancelDesktopUpdate>();
      const reports: DesktopUpdateStatusReport[] = [];
      const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
        latest: Effect.succeedNone,
        changes: Stream.empty,
        encoded: Stream.empty,
        handleControlForSource: () => Effect.void,
        removeControlSource: () => Effect.void,
        publishUpdateReport: (report) =>
          Effect.sync(() => {
            reports.push(report);
          }),
        updateRequests: Stream.fromQueue(requests),
        updateCommits: Stream.fromQueue(commits),
        updateCancellations: Stream.fromQueue(cancellations),
      });

      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* DesktopRemoteUpdates.listen.pipe(
        Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
      );
      yield* settle;
      yield* body({ reports, requests, commits, cancellations });
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
}

function terminalReports(reports: DesktopUpdateStatusReport[]): DesktopUpdateStatusReport[] {
  return reports.filter((report) => report.outcome !== undefined);
}

describe("DesktopRemoteUpdates", () => {
  // [fork:privacy-hardening] Verify remote update requests fail safely when auto-updates are hard-disabled.
  it.effect("fails remote update requests immediately with the fork disabled reason", () => {
    const harness = makeHarness();

    return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, request("req-1"));
        yield* settle;

        const terminals = terminalReports(reports);
        assert.deepEqual(
          terminals.map((report) => [report.requestId, report.outcome, report.reason]),
          [["req-1", "failed", FORK_DISABLED_REASON]],
        );
        assert.equal(terminals[0]?.state.status, "disabled");
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    );
  });

  it.effect("only saves the track on a host already running the release while disabled", () => {
    const harness = makeHarness({ savedChannel: "nightly" });

    return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* Queue.offer(requests, {
          ...request("req-track-only"),
          channel: "latest",
          targetVersion: "1.2.3",
        });
        yield* settle;

        assert.deepEqual(
          terminalReports(reports).map((report) => report.outcome),
          ["up-to-date"],
        );
        const state = yield* updates.getState;
        assert.equal(state.channel, "latest");
        assert.equal(state.status, "disabled");
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    );
  });

  it.effect("persists a requested track switch then fails with the fork disabled reason", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

    return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* Queue.offer(requests, {
          ...request("req-switch"),
          channel: "nightly",
          targetVersion: "1.2.4-nightly.20261027.1",
        });
        yield* settle;

        assert.equal((yield* updates.getState).channel, "nightly");
        assert.deepEqual(
          terminalReports(reports).map((report) => [report.requestId, report.outcome, report.reason]),
          [["req-switch", "failed", FORK_DISABLED_REASON]],
        );
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    );
  });

  it.effect("refuses to cross tracks remotely while WSL backends need their own checks", () => {
    const harness = makeHarness({ beforeSetUpdateChannel: Effect.void, wslBackend: true });

    return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* Queue.offer(requests, {
          ...request("req-wsl"),
          channel: "nightly",
          targetVersion: "1.2.4-nightly.20261027.1",
        });
        yield* settle;

        assert.deepEqual(
          terminalReports(reports).map((report) => report.outcome),
          ["failed"],
        );
        assert.include(terminalReports(reports)[0]?.reason ?? "", "Switch it on that machine");
        assert.equal((yield* updates.getState).channel, "latest");
      }),
    );
  });

  it.effect("rejects commit requests when no update can be prepared", () => {
    const harness = makeHarness();

    return runRemoteUpdatesTest(harness, ({ reports, commits }) =>
      Effect.gen(function* () {
        yield* Queue.offer(commits, {
          version: 1,
          type: "commitDesktopUpdate",
          requestId: "req-unprepared",
        });
        yield* settle;

        assert.deepEqual(
          terminalReports(reports).map((report) => [report.requestId, report.outcome, report.reason]),
          [["req-unprepared", "failed", "This desktop update is no longer prepared."]],
        );
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    );
  });

  it.effect("remembers a cancellation that arrives before its request starts", () => {
    const harness = makeHarness();

    return runRemoteUpdatesTest(harness, ({ reports, requests, cancellations }) =>
      Effect.gen(function* () {
        yield* Queue.offer(cancellations, {
          version: 1,
          type: "cancelDesktopUpdate",
          requestId: "req-early-cancel",
        });
        yield* Queue.offer(requests, request("req-early-cancel"));
        yield* settle;

        assert.deepEqual(terminalReports(reports), []);
        assert.equal(harness.checkCount(), 0);
      }),
    );
  });
});
