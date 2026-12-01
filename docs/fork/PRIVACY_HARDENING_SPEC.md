# T3 Code Privacy-Hardened Local Fork — 需求與實作規格文件

- **上游來源**：`https://github.com/pingdotgg/t3code` (MIT License)
- **基準 Commit**：`39503152` (Desktop `0.1.13`)
- **目標分支**：`fork/privacy-hardening`
- **適用情境**：純本機 / 單機多代理調度控制面板（不使用 T3 Connect 雲端中繼、不使用手機端 App 與推播）。

---

## 1. 背景與核心原則

### 1.1 現況盤點（基於 `c8014ad5` 原始碼實測）
1. **產品遙測預設開啟**：`apps/server/src/telemetry/AnalyticsService.ts` 預設內嵌 PostHog API Key 與 `https://ingest.t3.codes`，非 CI 環境下預設每 10 秒批次上報。
2. **身分識別 (`Identify.ts`)**：目前版本雖已移除讀取 `~/.codex/auth.json` 與 Claude 憑證的程式碼，但仍會於磁碟建立持久性匿名 UUID (`anonymousIdPath`)，並在 `getServerOwners` 讀取 `CLOUD_LINKED_USER_ID` 雜湊上報。
3. **Relay OTLP / Axiom 追蹤**：`packages/shared/src/otelEnvironment.ts`、`apps/server/src/cloud/publicConfig.ts`、`apps/server/src/cloud/relayTracing.ts`、`apps/web/src/cloud/publicConfig.ts` 預設啟用 Relay Tracing；瀏覽器端在特定模式下不受伺服器環境變數控制。
4. **T3 Connect 中繼與活動推播**：`apps/server/src/relay/AgentAwarenessRelay.ts` 與 `apps/web/src/cloud/publicConfig.ts` 仍包含 T3 Connect 連線、配對與將專案／執行緒標題送往中繼的邏輯。
5. **開機自動抓模型清單**：`packages/contracts/src/settings.ts` 預設 `enableProviderUpdateChecks: true`，`apps/server/src/provider/ModelManifest.ts` 會自動連線 `raw.githubusercontent.com/pingdotgg/t3code/main/.../model-manifest.json`。
6. **高風險預設權限**：`packages/contracts/src/providerPolicy.ts` 預設 `DEFAULT_RUNTIME_MODE = "full-access"`（無沙盒、`bypassPermissions` / `danger-full-access`）。
7. **桌面端自動更新**：`apps/desktop/src/updates/DesktopUpdates.ts` 在打包版本預設啟用自動更新，可能將本 Fork 覆蓋回官方版本。

### 1.2 實作策略：保留介面、抽換底層（Stubbing / No-op）
為大幅降低未來 `git rebase` / `git merge` 上游更新時的衝突成本：
- **禁止**大量刪除散落於各模組的遙測或 Relay 呼叫點。
- **保留**既有的 TypeScript 型別、Effect `Context.Service` 介面與公開函式簽章。
- **在底層實作處直接 No-op / Hard-disable**，確保零外部遙測、零中繼外連、零自動更新。
- 每個修改區塊請加上簡短清楚的註解標記：`// [fork:privacy-hardening] ...`，方便日後追上游時一眼識別。

---

## 2. 工作項目與實作規格（WP1 – WP6）

### WP1：徹底停用產品遙測與身分識別
- **目標檔案 1**：`apps/server/src/telemetry/AnalyticsService.ts`
  - 移除硬編碼的 `T3CODE_POSTHOG_KEY` (`phc_XOWci4oZP4VvLiEyrFqkFjP4CZn55mjYYBMREK5Wd6m`) 與 `T3CODE_POSTHOG_HOST` (`https://ingest.t3.codes`) 預設值（改為空字串 `""`）。
  - 將 `make` 改為直接回傳 No-op 的 `AnalyticsService` 實作：
    - `record: () => Effect.succeed(false)`
    - `flush: Effect.void`
    - `recordOwners: () => Effect.void`
  - **禁止**啟動 10 秒背景 flush fiber 與 shutdown finalizer HTTP 請求。
- **目標檔案 2**：`apps/server/src/telemetry/Identify.ts`
  - `getTelemetryIdentity` 直接回傳 `Effect.succeed({ distinctId: null, installId: null })`，不再讀寫 `anonymousIdPath`。
  - `getServerOwners` 直接回傳 `Effect.succeed([])`，不再讀取 `CLOUD_LINKED_USER_ID`。

### WP2：徹底停用 Relay OTLP / Axiom 追蹤（Server + Web）
- **目標檔案 1**：`packages/shared/src/otelEnvironment.ts`
  - `isRelayTracingEnabled` 固定回傳 `false`。
  - （註：保留使用者自行設定本機 OTLP receiver 的 `resolveSignalEndpoint` 功能不受影響，只封鎖 T3 Relay Tracing。）
- **目標檔案 2**：`apps/server/src/cloud/publicConfig.ts`
  - `resolveRelayClientTracingConfig` 固定回傳 `null`。
- **目標檔案 3**：`apps/server/src/cloud/relayTracing.ts`
  - `allowedFor` 固定回傳 `false`。
  - `relayLayer` 固定傳入 `null` config 且 `isEnabled: () => false`。
- **目標檔案 4**：`apps/web/src/cloud/publicConfig.ts`
  - `relayTelemetryEnabled()` 固定回傳 `false`。
  - `resolveRelayTracingConfig()` 固定回傳 `null`。

### WP3：停用 T3 Connect 雲端中繼與活動推播（純本機模式）
- **目標檔案 1**：`apps/server/src/cloud/config.ts`
  - `readAgentActivityPublishingActive` 固定回傳 `Effect.succeed(false)`。
  - `readRelayConnection` 固定回傳 `Effect.succeed(null)`。
- **目標檔案 2**：`apps/server/src/relay/AgentAwarenessRelay.ts`
  - `make` 直接回傳 No-op 實作：
    - `publishThread: () => Effect.void`
    - `drain: Effect.void`
    - `requestCatchUp: () => Effect.void`
    - `start: () => Effect.void`
  - 不啟動任何背景排程或監聽 domain events 推送至外部 Relay。
- **目標檔案 3**：`apps/web/src/cloud/publicConfig.ts`
  - `resolveCloudPublicConfig()` 回傳所有欄位皆為 `null`（`clerkPublishableKey: null`, `clerkJwtTemplate: null`, `relayUrl: null`, `relayTracing: { tracesUrl: null, tracesDataset: null, tracesToken: null }`）。
  - `hasCloudPublicConfig()` 固定回傳 `false`，讓前端安全隱藏／停用 T3 Connect 登入與遠端配對流程。

### WP4：停用開機與背景遠端抓取 `model-manifest.json`
- **目標檔案 1**：`packages/contracts/src/settings.ts`
  - 將 `enableProviderUpdateChecks` 的 `Schema.withDecodingDefault` 預設值從 `true` 改為 `false`。
- **目標檔案 2**：`apps/server/src/provider/ModelManifest.ts`
  - 將 `layer` 改為使用 `layerBundledOnly`（並確保 `make` 也直接回傳 `BundledOnlyModelManifest`），完全只使用打包在專案內的 `apps/server/src/provider/model-manifest.json`，不對 `raw.githubusercontent.com` 發起任何 HTTP 請求。

### WP5：調降新執行緒預設權限（`full-access` -> `approval-required`）
- **目標檔案**：`packages/contracts/src/providerPolicy.ts`
  - 將 `export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";` 改為 `"approval-required"`（對應介面上的 Supervised / 需人工核准模式）。
  - 保留使用者於 UI 設定或單一執行緒手動切換其他模式的彈性。

### WP6：停用桌面端自動更新（避免被官方版覆蓋）
- **目標檔案**：`apps/desktop/src/updates/DesktopUpdates.ts`
  - 在 `getAutoUpdateDisabledReason` 最上方直接回傳 `"Automatic updates are disabled in this privacy-hardened fork."`，確保打包後的 Electron 應用程式不會向 GitHub Releases 檢查或下載官方更新。

### WP7：移除本機 Token / Keyring 讀取與 `v1internal` UA 偽裝（已由上游原生移除）
- **現況**：上游於同步至 `1bd40a64` 前已原生刪除 `apps/server/src/provider/antigravityUsageLimits.ts`，並將 `probeUsage` / `clearUsage` 自 `AntigravityDriver.ts` 與 `AntigravityProvider.ts` 移除，不再讀取 `acp_token.json`、`@napi-rs/keyring`、Windows `CredReadW` 或偽裝 `antigravity/hub/2.24.0` UA 呼叫 `v1internal` 端點，因此 WP7 不再需要額外維護 fork patch。

### WP8：徹底停用所有使用量與額度檢查功能（降低被封鎖風險）
- **目標**：移除或 stub 所有向 Provider API / SDK / 本機憑證探測剩餘額度（quota / rate limits）與使用量彙整的功能，並隱藏 Web UI 入口。
- **Provider 層停用項目**：
  - **Claude**：`apps/server/src/provider/ClaudeProvider.ts` 跳過 `q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` 且不附帶 `usageLimits`；`apps/server/src/provider/Drivers/ClaudeDriver.ts` 調整 `capabilitiesProbeCache` TTL 不再因缺少 `usage` 而重複探測；`apps/server/src/provider/claudeResetCredits.ts` 的 `readClaudeResetCredits` / `consumeClaudeResetCredit` 改為 no-op（不再讀取 `~/.claude/.credentials.json` 或呼叫 `https://api.anthropic.com/api/oauth/usage` / `reset_rate_limits`）。
  - **Codex**：`apps/server/src/provider/CodexProvider.ts` 停用 `account/rateLimits/read`（`readCodexRateLimits`）並省略 `usageLimits`。
  - **Cursor**：`packages/provider-cursor/src/server/usageLimits.ts` 的 `readCursorUsageLimits` 直接回傳 `unsupported`（不呼叫 `GetCurrentPeriodUsage`）；`packages/provider-cursor/src/server/CursorUsageAccounts.ts` stub 為空掃描。
  - **Grok**：`packages/provider-grok/src/server/usageLimits.ts` 的 `readGrokAccount` 直接回傳 `unsupported`（不讀取憑證或呼叫 `GROK_USAGE_URL`）。
  - **OpenCode**：`packages/provider-opencode/src/server/usageLimits.ts`（`readOpenCodeGoUsageLimits`）與 `packages/provider-opencode/src/server/v2/usageLimits.ts`（`readServerUsageLimits`）直接回傳 `unsupported`。
- **Server 集中式使用量服務 Stub**：
  - `apps/server/src/usage/UsageService.ts`：回傳空的 `UsageSummary` 與 `unavailable` pricing，不掃描 transcript、不呼叫 `CursorUsageAccounts`、不抓取 `raw.githubusercontent.com/BerriAI/litellm/...`。
  - `apps/server/src/usage/UsageLimitSources.ts`：回傳空陣列與 no-op `refresh`，不啟動背景輪詢或外部 HTTP 請求。
- **Web UI 入口隱藏**：
  - 隱藏 `apps/web/src/components/sidebar/SidebarChrome.tsx` 的 Usage 側邊欄按鈕、`apps/web/src/components/CommandPalette.tsx` 的 `"Open usage"` 指令、`apps/web/src/shortcuts/commandPaletteCommands.ts` 的 `usage.open` 快捷鍵導向，以及 `apps/web/src/components/settings/ProviderSettingsPanel.tsx` 的 `<UsageProviderSettings />`。

---

## 3. 驗證與測試驗收標準（Acceptance Criteria）

子代理完成實作後，必須逐項驗證並回報結果：

1. **相依套件與編譯 / 型別檢查**：
   - 確認相關套件可通過 TypeScript 型別檢查（`typecheck` / `tsc` / `vp`），無型別錯誤。
2. **單元測試更新與通過**：
   - 更新受影響的既有關聯測試，並確認以下測試全數通過（若測試原本驗證「預設開啟遙測／遠端抓取／full-access」，應調整為驗證本 Fork 的安全預設值）：
     - `apps/server/src/telemetry/AnalyticsService.test.ts`
     - `apps/server/src/telemetry/Identify.test.ts`
     - `apps/server/src/cloud/publicConfig.test.ts`
     - `apps/server/src/cloud/relayTracing.test.ts`
     - `apps/server/src/provider/ModelManifest.test.ts`
     - `apps/web/src/lib/runtime.test.ts`
     - `apps/desktop/src/updates/DesktopUpdates.test.ts`
     - `packages/contracts` 與 `packages/shared` 中對應的測試
3. **靜態外連稽核（Grep Audit）**：
   - 確認執行期程式碼（排除 `docs/`、`apps/marketing/`、`apps/mobile/`、`infra/` 與測試 fixture）不再存在有效預設指向 `ingest.t3.codes`、硬編碼 PostHog key (`phc_...`) 或遠端抓取 `model-manifest.json` 的行為。
4. **Git 狀態乾淨**：
   - 所有變更位於 `fork/privacy-hardening` 分支，diff 精簡且均有 `// [fork:privacy-hardening]` 註解標記。

---

## 4. 未來同步上游（Upstream Sync）維護清單

日後執行 `git fetch upstream && git merge upstream/main` 後，請務必重新檢查：
1. `git grep -E "ingest\.t3\.codes|axiom\.co|posthog|relay\.t3\.codes|auth\.json|raw\.githubusercontent\.com|v1internal|antigravity/hub|usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET|/api/oauth/usage|account/rateLimits/read|GetCurrentPeriodUsage|BerriAI/litellm|/api/experimental/usage/limits"`
2. 確認 `apps/server/src/telemetry/` 沒有新增獨立於 `AnalyticsService` 的 HTTP 上報模組。
3. 確認 `apps/server/src/provider/antigravityUsageLimits.ts` 維持透過本機 `agy -p /usage` 查詢，未還原為讀取本機憑證或呼叫 `v1internal`。
4. 重新跑完第 3 節的測試清單，並在初次執行時搭配防火牆或 `/etc/hosts` 封鎖 `ingest.t3.codes`、`api.axiom.co`、`relay.t3.codes` 進行雙重防護。

---

## 5. macOS 打包 `.dmg` 安裝檔與本機開發啟動步驟

### 5.1 前置環境需求（macOS Host，只需安裝一次）
1. **Xcode Command Line Tools**：
   ```bash
   xcode-select --install
   ```
2. **Node.js**：對齊 `package.json` 的 `engines.node`（目前為 `26.13.1`，可用 `fnm` / `nvm` / `volta` 管理）。
3. **Rust / Cargo（打包 `.dmg` 編譯 `native/resource-monitor` 必需）**：
   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   source "$HOME/.cargo/env"
   # Apple Silicon (M1–M4)
   rustup target add aarch64-apple-darwin
   # 若需打包 Intel Mac 版本，另加：
   # rustup target add x86_64-apple-darwin
   ```

### 5.2 安裝 macOS 原生相依套件
> 若曾在 Linux 容器內安裝過 `node_modules/`，務必在 macOS 上重新執行一次，確保 Electron 與原生 addon 為 macOS 平台執行檔。

```bash
cd <你的 macOS t3code 路徑>
npx -y pnpm@12.14.0 install --frozen-lockfile
```
*(若 macOS 已全域安裝 `pnpm`，可直接用 `pnpm` 取代 `npx -y pnpm@12.14.0`。)*

### 5.3 打包 macOS `.dmg` 安裝檔
- **Apple Silicon（arm64）**：
  ```bash
  npx -y pnpm@12.14.0 dist:desktop:dmg:arm64
  ```
- **Intel Mac（x64）**：
  ```bash
  npx -y pnpm@12.14.0 dist:desktop:dmg:x64
  ```
- 產出位置：打包完成的 `.dmg` 位於專案目錄的 `release/`（或終端機最後印出的產物路徑），雙擊掛載後將 App 拖入 `/Applications` 即可使用。

### 5.4 本機開發模式啟動（不需打包、不需 Rust）
- **Electron 桌面開發模式**（加上 `T3CODE_DEV_MEMORY_LIMIT_GB=0` 避免首次打包超過 `dev-runner` 預設 3.9 GiB 上限被中止）：
  ```bash
  T3CODE_DEV_MEMORY_LIMIT_GB=0 npx -y pnpm@12.14.0 dev:desktop
  ```
- **純 Web 開發模式**（啟動後開啟終端機印出的 `http://localhost:5733/pair#token=...`）：
  ```bash
  npx -y pnpm@12.14.0 dev
  ```
