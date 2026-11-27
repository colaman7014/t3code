// [fork:privacy-hardening] Stub CursorUsageAccounts to disable account usage caching and API requests.
import type { ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderUsageScan } from "@t3tools/provider-core/server/usage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class CursorUsageAccounts extends Context.Service<
  CursorUsageAccounts,
  {
    readonly scan: (input: {
      readonly instances: ReadonlyArray<{
        readonly instanceId: ProviderInstanceId;
        readonly environment: NodeJS.ProcessEnv;
      }>;
      readonly windowStartMs: number;
      readonly retentionCutoffMs: number;
      readonly awaitRefresh: boolean;
    }) => Effect.Effect<ReadonlyArray<ProviderUsageScan>>;
    readonly awaitPersisted: Effect.Effect<void>;
  }
>()("@t3tools/provider-cursor/server/CursorUsageAccounts") {}

const make = Effect.sync(() =>
  CursorUsageAccounts.of({
    scan: Effect.fn("CursorUsageAccounts.scan")(() => Effect.succeed([])),
    awaitPersisted: Effect.void,
  }),
);

export const layer = Layer.effect(CursorUsageAccounts, make);
