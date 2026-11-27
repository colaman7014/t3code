import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const FORK_DISABLED_REASON = "Automatic updates are disabled in this privacy-hardened fork.";

describe("DesktopUpdates", () => {
  // [fork:privacy-hardening] Verify automatic updates stay disabled regardless of platform or package type.
  it.effect("disables automatic updates across platforms and package types", () =>
    Effect.gen(function* () {
      const configureHarness = (options: Parameters<typeof makeHarness>[0]) => {
        const harness = makeHarness(options);
        return Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            const desktopState = yield* DesktopState.DesktopState;
            yield* updates.configure;
            return {
              state: yield* updates.getState,
              reason: yield* updates.disabledReason,
              canInstallUpdates: yield* Ref.get(desktopState.canInstallUpdates),
              checkCount: harness.checkCount(),
              listenerCount: harness.listenerCount(),
            };
          }),
        ).pipe(Effect.provide(harness.layer));
      };

      const macos = yield* configureHarness({ platform: "darwin" });
      assert.equal(macos.state.status, "disabled");
      assert.isFalse(macos.state.enabled);
      assert.equal(macos.state.message, FORK_DISABLED_REASON);
      assert.deepEqual(macos.reason, Option.some(FORK_DISABLED_REASON));
      assert.isFalse(macos.canInstallUpdates);
      assert.equal(macos.checkCount, 0);
      assert.equal(macos.listenerCount, 0);

      const deb = yield* configureHarness({ platform: "linux", packageType: "deb\n" });
      assert.equal(deb.state.status, "disabled");
      assert.isFalse(deb.state.enabled);
      assert.equal(deb.state.message, FORK_DISABLED_REASON);
      assert.isFalse(deb.canInstallUpdates);

      const unmarked = yield* configureHarness({ platform: "linux", packageType: undefined });
      assert.equal(unmarked.state.status, "disabled");
      assert.isFalse(unmarked.state.enabled);
      assert.equal(unmarked.state.message, FORK_DISABLED_REASON);
      assert.isFalse(unmarked.canInstallUpdates);
    }),
  );

  it.effect("keeps the disabled reason across configuration, polling windows, and channel changes", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("8 hours");

        const configured = yield* updates.getState;
        assert.equal(configured.status, "disabled");
        assert.isFalse(configured.enabled);
        assert.equal(configured.message, FORK_DISABLED_REASON);
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.listenerCount(), 0);

        const changed = yield* updates.setChannel("nightly");
        assert.equal(changed.channel, "nightly");
        assert.isFalse(changed.enabled);
        assert.equal(changed.status, "disabled");
        assert.equal(changed.message, FORK_DISABLED_REASON);
        assert.equal(harness.sentStates.at(-1)?.message, FORK_DISABLED_REASON);
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses check, download, install, and installPrepared calls", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        const checkResult = yield* updates.check("menu");
        assert.isFalse(checkResult.checked);
        assert.equal(checkResult.state.status, "disabled");

        const downloadResult = yield* updates.download;
        assert.isFalse(downloadResult.accepted);
        assert.isFalse(downloadResult.completed);

        const installResult = yield* updates.install;
        assert.isFalse(installResult.accepted);
        assert.isFalse(installResult.completed);

        const preparedResult = yield* updates.installPrepared("1.2.4");
        assert.isFalse(preparedResult.accepted);
        assert.isFalse(preparedResult.completed);
        assert.isFalse(preparedResult.failed);

        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("surfaces channel persistence errors while remaining disabled", () => {
    const harness = makeHarness({
      setUpdateChannelError: new DesktopAppSettings.DesktopSettingsWriteError({
        operation: "replace-settings-file",
        path: "desktop-settings.json",
        cause: new Error("rename failed"),
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates.setChannel("nightly").pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelPersistenceError");
        const state = yield* updates.getState;
        assert.equal(state.channel, "latest");
        assert.equal(state.status, "disabled");
        assert.equal(state.message, FORK_DISABLED_REASON);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("describeUpdateErrorCause", () => {
  it("removes URLs, credentials, response bodies, and headers from summaries", () => {
    const messages = [
      "Cannot download https://user:url-secret@example.com/update?token=query-secret, status 403",
      "Request failed: Bearer bearer-secret",
      "Request failed: Basic basic-secret",
      "Request failed: Authorization: Bearer header-secret",
      "Request failed: Cookie=session-secret",
      "Request failed: api_key=\"key-secret\" password='password-secret' access_token=token-secret",
      '404 Not Found\n{"body":"body-secret"}\nHeaders: cookie=header-secret',
      "Request failed\rHeaders: cookie=header-secret",
    ];

    for (const message of messages) {
      const summary = DesktopUpdates.describeUpdateErrorCause(new Error(message));
      assert.include(summary, "Error:");
      assert.notInclude(summary, "secret");
      assert.notInclude(summary, "https://");
      assert.notInclude(summary, "Headers:");
    }
    assert.equal(
      DesktopUpdates.describeUpdateErrorCause("404 Not Found\nbody-secret"),
      "404 Not Found",
    );
  });

  it("bounds long messages, parallel failures, and cyclic causes", () => {
    const longError = new Error("x".repeat(10_000));
    const parallel = Cause.combine(Cause.fail(longError), Cause.die(longError));
    assert.isAtMost(DesktopUpdates.describeUpdateErrorCause(parallel).length, 1024);

    const cyclic = new Error("retry failed");
    cyclic.cause = cyclic;
    assert.include(DesktopUpdates.describeUpdateErrorCause(cyclic), "[truncated cause]");
    assert.isAtMost(DesktopUpdates.describeUpdateErrorCause(cyclic).length, 1024);

    const describeCause = (outer: string, inner: string) =>
      DesktopUpdates.describeUpdateErrorCause(
        Object.assign(new Error(outer), { cause: new Error(inner) }),
      );
    const a = "a".repeat(512);
    const b = "b".repeat(485);
    assert.equal(describeCause(`${a.slice(1)}🚀`, "b"), `Error: ${a.slice(1)}; caused by Error: b`);
    assert.equal(describeCause(a, `${b}🚀`), `Error: ${a}; caused by Error: ${b}`);
  });

  it("does not serialize arbitrary payloads or let unreadable errors break logging", () => {
    assert.equal(DesktopUpdates.describeUpdateErrorCause({ payload: "secret" }), "object");
    const unreadable = Object.defineProperty({}, "message", {
      get() {
        throw new Error("unreadable error");
      },
    });
    assert.equal(DesktopUpdates.describeUpdateErrorCause(unreadable), "UnknownError");
  });
});

describe("DesktopUpdates under a managed policy", () => {
  const message = "Example Corp manages T3 Code updates.";
  const managed = (
    policy: Partial<DesktopUpdatePolicy.UpdatePolicy>,
  ): DesktopUpdatePolicy.UpdatePolicy => ({
    ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
    message,
    ...policy,
  });

  it.effect("keeps updates disabled with the fork reason even when policy provides a feedUrl", () => {
    const harness = makeHarness({
      appVersion: "1.2.3-nightly.20261028.1",
      policy: managed({ allowNightly: false, feedUrl: "https://updates.example.com/t3code" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("10 minutes");

        const state = yield* updates.getState;
        assert.equal(state.status, "disabled");
        assert.isFalse(state.enabled);
        assert.equal(state.message, FORK_DISABLED_REASON);
        assert.isUndefined(state.channelBlockedByPolicy);
        assert.isFalse((yield* updates.check("menu")).checked);
        assert.deepEqual(yield* updates.disabledReason, Option.some(FORK_DISABLED_REASON));
        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.listenerCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses the nightly channel without nightly", () => {
    const harness = makeHarness({ policy: managed({ allowNightly: false }) });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const error = yield* updates.setChannel("nightly").pipe(Effect.flip);
        assert.equal(error._tag, "DesktopUpdateChannelManagedError");
        assert.equal((yield* updates.getState).channel, "latest");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
