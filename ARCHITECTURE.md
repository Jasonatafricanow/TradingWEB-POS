# TradingWEB POS architecture (one-page map)

A short map for someone about to change the code: how the app's layers depend on each other, the
contract with the TradingWEB server, and the mistakes already made once. The full server contract is in
[docs/BACKEND_API.md](docs/BACKEND_API.md) (Chinese); design intent is in [DEVELOPMENT.md](DEVELOPMENT.md).

Checked against `main` on 2026-12-05.

## 1. Core module dependencies

Expo / React Native, file-based routes in `app/`, everything else in `src/`. Arrows mean "imports".

```mermaid
flowchart TB
  APP["app/<br/>screens: login, register tabs, cart,<br/>checkout, pending, shift, reports, settings"] --> CMP["src/components"]
  APP --> ST & SVC & API & HW
  CMP --> ST
  ST["src/stores<br/>zustand: auth, cart, pending queue, shift, audit, settings"] <--> SVC["src/services<br/>sync, operator session, login, telemetry"]
  SVC <--> API["src/api<br/>client.ts (HTTPS rule), adapters/tradingweb.ts,<br/>contracts/pos.ts"]
  ST <--> API
  HW["src/hardware<br/>scanner: HID / BLE<br/>printer: ESC/POS, transports"] --> SVC
  API -->|"HTTPS JSON"| TW[("TradingWEB server<br/>/api/admin/pos/*")]
  ST --> SS[("expo-secure-store<br/>tokens, sync HMAC key")]
```

| Module | Owns | Notes |
|---|---|---|
| [`src/api/`](src/api) | HTTP client and the TradingWEB adapter; request/response mapping | [`client.ts`](src/api/client.ts) refuses plain HTTP except localhost/emulator |
| [`src/stores/`](src/stores) | Local state, persisted: cart, auth/PIN, shift, audit chain, **pending sales queue** ([`pending.ts`](src/stores/pending.ts), persisted schema version 3) | |
| [`src/services/`](src/services) | Replay decisions ([`sync.ts`](src/services/sync.ts)), operator session, login, request hashing and HMAC ([`syncIntegrityKey.ts`](src/services/syncIntegrityKey.ts)) | |
| [`src/hardware/`](src/hardware) | Scanner and printer adapters behind one interface each | Checkout logic does not know the transport |
| [`src/config/`](src/config) | Deployment URL rules, branding (`setBrand`, `EXPO_PUBLIC_POS_BRAND_*`) | Brand is configuration, never hard-coded |
| [`src/i18n/`](src/i18n) | zh / en / pt strings | New visible literals fail `npm run i18n:check` |

`api`, `stores` and `services` import one another (for example the client reads the token from the auth
store, and the pending store calls the sync service). There is no strict layer order between those three;
keep new cross-imports to a minimum.

## 2. Interface contracts

**Server authority.** The till is never the final authority for orders, stock or staff identity. Local
state is a *pending intent* until the server has accepted it.

**Checkout** (`POST /api/admin/pos/checkout`, server side in TradingWEB
[`pos-contracts.ts`](https://github.com/Jasonatafricanow/TradingWEB/blob/main/src/services/admin/pos-contracts.ts)):

- Every checkout carries an `idempotency_key`, created once when checkout opens and reused on every
  retry. (Older notes, including a comment in `app/checkout.tsx`, call it `client_ref`; the wire field
  is `idempotency_key`.)
- Same key + same request hash → the server returns the stored order; same key + different body →
  `409 IDEMPOTENCY_KEY_REUSED`.
- A queued sale is replayed with `origin: "offline_replay"` and `occurred_at`. The server records it
  even if stock ran out and opens a reconciliation task
  ([TradingWEB ADR-0001](https://github.com/Jasonatafricanow/TradingWEB/blob/main/docs/adr/ADR-0001-offline-sale-is-a-fact.md)).
- Against an old server that answers `400 CHECKOUT_REQUEST_INVALID` with "Unrecognized key", the till
  retries once without those two fields.

**Pending queue states** (`PendingStatus` in [`pending.ts`](src/stores/pending.ts)):
`pending → syncing → synced`, plus `blocked` (integrity check failed or the account must sign in again) and `needs_reconcile` (the
server refused a sale that already happened). Replay decisions (`classifyReplayError` in
[`sync.ts`](src/services/sync.ts)): `401` → reauth, `OPERATOR_MISMATCH` → wait for that cashier,
retryable → retry, anything else → `needs_reconcile`. Sync-all skips `needs_reconcile`; only a person
pressing Retry sends it again, and deleting it needs manager approval. Queued requests are frozen and
HMAC-checked with a key kept in secure storage.

## 3. Pitfalls already hit

| What went wrong | Fix / record | Guard now |
|---|---|---|
| A queued offline sale refused for stock went to `blocked`, and the only exit was a manager-approved delete: money taken, no order in the books. | [#9](https://github.com/Jasonatafricanow/TradingWEB-POS/pull/9) with server [TradingWEB#17](https://github.com/Jasonatafricanow/TradingWEB/pull/17): replay as a fact, `needs_reconcile` instead of drop, queue migration to v3 requeues sales an older version parked as oversold. | [`src/stores/__tests__/pending.test.ts`](src/stores/__tests__/pending.test.ts), [`src/services/__tests__/sync.test.ts`](src/services/__tests__/sync.test.ts) |
| Release order: if the till upgrades before the server, the v3 migration replays the parked backlog against the old server, which refuses it again into `needs_reconcile`, and each sale then needs a manual retry. | Found in the owner's review of the fix. | **Deploy the TradingWEB server first, then the tills.** |
| The API client accepted plain-HTTP remote endpoints, and the CI workflow did not run on `main`. | [#2](https://github.com/Jasonatafricanow/TradingWEB-POS/pull/2): HTTPS required except localhost/emulator. | [`src/api/__tests__/client.test.ts`](src/api/__tests__/client.test.ts) |
| Returns were not validated or replayable, and a replacement checkout after an exchange could retry without its own identity. | [#5](https://github.com/Jasonatafricanow/TradingWEB-POS/pull/5). | Store and service tests |
| A transitive dependency (`shell-quote`) had a critical advisory. | [#3](https://github.com/Jasonatafricanow/TradingWEB-POS/pull/3). | — |
| `npm run i18n:check` compares against commit `8866d98` from [`scripts/i18n-baseline.json`](scripts/i18n-baseline.json); in a shallow clone that commit is missing and the check fails. | Fetch it first: `git fetch --depth=1 origin 8866d98454d3921fd41daa5c319e2d82991aa112`. | — |

## 4. Rules a change must keep

- Never drop a sale that already happened: a refused replay goes to `needs_reconcile`, never silently
  deleted, never auto-retried in a loop.
- One idempotency key per checkout, reused on every retry of that checkout.
- Tokens and the sync HMAC key stay in `expo-secure-store`, not AsyncStorage.
- Hardware stays behind the scanner/printer adapters; physical device compatibility is tested
  separately ([docs/设备兼容矩阵.md](docs/设备兼容矩阵.md)) and is not proven by CI.
- The local PIN hash is an application control, not server-grade credential storage.

Known gaps (from ADR-0001): a sale whose price changed while offline cannot be fixed by retry; the
server counts a replayed sale in the shift open at replay time, not the one where it happened.

## 中文说明

本文是 POS 端的一页架构地图：第 1 节是 `app/` 与 `src/` 各层依赖，第 2 节是与 TradingWEB 服务端的接口约定
（幂等键、离线补传、待同步队列状态），第 3 节是已经踩过的坑和对应 PR。最重要的一条：**先升级服务端，再升级
收银端**。完整后端契约见 [docs/BACKEND_API.md](docs/BACKEND_API.md)。
