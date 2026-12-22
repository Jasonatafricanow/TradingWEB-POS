# AGENTS.md — TradingWEB-POS

## Build-Time Demo Isolation & Bundle Invariant
- `EXPO_PUBLIC_ENABLE_MOCK` (`src/api/dataSourcePolicy.ts`) gates `MockDataSource` at build time (default disabled).
- Production Android bundles MUST pass `scripts/verify-android-bundle.mjs`: 0 leaked mock/demo markers AND size `<= DEFAULT_MAX_ANDROID_BUNDLE_BYTES` (4,000,000 bytes).

## Untrusted Boundaries (Parse & Fail Closed Here)
- **HTTP API & origin binding**: `src/api/client.ts` (HTTPS-only outside dev localhost/emulator; `tokenIssuerOrigin` & `operatorSessionIssuerOrigin` must match active server origin), `src/api/adapters/tradingweb.ts`.
- **Persisted storage**: `AsyncStorage` / Zustand migrations (`src/stores/**`) are untrusted; tokens and sync HMAC keys stay in `expo-secure-store`, never `AsyncStorage`.
- **Hardware I/O**: `src/hardware/printer/**` (ESC/POS, network ports/host policy) and `src/hardware/scanner/**` (HID/BLE) stay behind adapter interfaces.

## Cross-Store, Origin & ADR-0001 Invariants
- Server is authoritative; every checkout reuses one `idempotency_key` across retries; isolate store/origin scopes via `src/services/sourceIdentity.ts`.
- **ADR-0001 offline replay**: queued sales replay with `origin: "offline_replay"` + `occurred_at`; refused sales move to `needs_reconcile` (never silently dropped or auto-retried in a loop). Always deploy TradingWEB server before POS tills.

## SSOT, Testing & Density Law
- Wire contracts: `src/api/contracts/pos.ts`; i18n: `src/i18n/` + `scripts/i18n-baseline.json`; lint baseline: `scripts/eslint-baseline.json`.
- Write black-box tests (`npm test`: Vitest + Jest Native); never mock private internals or weaken assertions.
- **Bugfix / refactor PRs**: scrutinize Net LOC; **new features**: minimal layers, `--max-warnings=0`, zero new `any`, `no-empty`, or `no-useless-catch`.
- Verify before committing: `npm run typecheck && npm run lint && npm run lint:baseline && npm run i18n:check && npm test && npm run bundle:android`.
