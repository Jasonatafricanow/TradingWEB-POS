# TradingWEB POS — Offline Sync Semantics, Hardware & Scope Boundaries

> Complete offline replay rules, server-first upgrade ordering, hardware adapter boundaries, local security controls, and explicit non-claims moved from [README.md](../README.md).

---

## 1. Runtime Shape

```mermaid
flowchart TB
  U["cashier / scanner / local UI"] --> L["cart + shift +<br/>local pending state"]
  L --> HW["hardware adapters<br/>scanner / receipt / print"]
  L --> A["TradingWEB API adapter<br/>retries carry a client_ref<br/>idempotency key"]
  A --> S[("server-side order /<br/>inventory authority")]
```

---

## 2. Offline Replay, Reconciliation & Upgrade Order

A sale that cannot reach the server remains pending locally and retries later with a cross-boundary `client_ref` idempotency key so retries represent the same intended transaction instead of a second order. The POS client never becomes final authority over shared business state merely because it operates offline.

- **Replay as fact (`origin: offline_replay`)**: If stock ran out while offline, TradingWEB still records the order and payment and opens a reconciliation task for the shortfall ([TradingWEB ADR-0001](https://github.com/Jasonatafricanow/TradingWEB/blob/main/docs/adr/ADR-0001-offline-sale-is-a-fact.md)).
- **`needs_reconcile` safety net**: If the server refuses a queued sale for another reason (such as a price change), the till preserves it under `needs_reconcile` instead of silently dropping it from the books.
- **Backward compatibility & upgrade order**: Against an older server that does not recognize the two new fields, the till retries once without them so sales sync wherever stock covers them. **Upgrade the TradingWEB server first**: upgrading a v4+ till before the server causes oversold offline sales to fail once more and wait in `needs_reconcile` for manual retry. Across the one-time pre-v4 (`version < 4`) to v4 security upgrade (which binds every queued sale to a keyed `HMAC-SHA256` over `sourceScope`), drain pending queues before upgrading whenever possible; any remaining pre-v4 unscoped entries are never transparently re-signed or auto-replayed, and instead move to `needs_reconcile` with their original `lastError` preserved for back-office verification and manager-approved deletion.

---

## 3. Hardware Abstraction & Local Controls

Hardware concerns stay decoupled from checkout logic under:

```text
src/hardware/scanner/
src/hardware/printer/
```

Adapters exist for camera, HID, BLE, TCP, and system-print paths; public repo code and CI do **not** guarantee physical compatibility with every scanner or printer model (see [docs/设备兼容矩阵.md](设备兼容矩阵.md) and [docs/BACKEND_API.md](BACKEND_API.md)).

### Authentication & Local Controls

- Application tokens persist in `expo-secure-store` instead of plain app storage.
- Staff/manager PIN flows enforce local rate-limiting and lockout behavior.
- Sensitive local activity logs include hash-chain integrity verification.
- Server connections require HTTPS.

Local PIN handling is an application control, not server-grade password storage or hardware-backed credential security; evaluate production deployments together with TradingWEB server authentication and your store device threat model.

---

## 4. Automated Quality Gate & Explicit Non-Claims

GitHub Actions (Windows) runs:

```text
npm ci && npm run typecheck && npm test && npm run lint && npm run i18n:check && npm run bundle:android
```

This repository does **not** by itself establish Shopify POS product parity, multi-store fleet operations, compatibility across every advertised scanner/printer model, payment-network certification, long-duration store load testing, or physical-device validation from an Android bundle alone.
