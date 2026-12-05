# TradingWEB POS

[![quality](https://github.com/Jasonatafricanow/TradingWEB-POS/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB-POS/actions/workflows/quality.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Expo](https://img.shields.io/badge/Expo-SDK%2053-000020?logo=expo&logoColor=white)
![React Native](https://img.shields.io/badge/React%20Native-0.79-61DAFB?logo=react&logoColor=black)

**The in-store register for TradingWEB: keeps selling when the network drops, and never turns a retry into a second order.**

TradingWEB POS is a React Native / Expo client for store-side sales workflows that connect
to TradingWEB. The project focuses on three engineering problems:

- keeping a store workflow usable when connectivity is unreliable;
- separating hardware-specific behavior behind adapters;
- preventing retries from becoming duplicate server-side business effects.

It includes a local demo/mock mode, but demo completeness should not be read as proof that
every live hardware/payment path has been field-validated.

<p align="center"><img src="docs/images/demo-mode.jpg" width="820" alt="TradingWEB POS demo mode: staff PIN, register, cart"></p>
<p align="center"><sub>Built-in demo mode with its fictional catalog and staff, rendered with Expo web at a phone-sized viewport: staff PIN unlock, register, cart. Layout matches the app; the device build adds scanner/printer adapters.</sub></p>

```bash
npm ci
npx expo start    # choose "Demo mode" on the login screen: built-in fictional catalog and staff
```

---

## Runtime shape

One-page map (module dependencies, server contract, pitfalls already hit): [ARCHITECTURE.md](ARCHITECTURE.md).

```mermaid
flowchart TB
  U["cashier / scanner / local UI"] --> L["cart + shift +<br/>local pending state"]
  L --> HW["hardware adapters<br/>scanner / receipt / print"]
  L --> A["TradingWEB API adapter<br/>retries carry a client_ref<br/>idempotency key"]
  A --> S[("server-side order /<br/>inventory authority")]
```

## Offline and retry boundary

A sale that cannot reach the server can remain pending locally and be retried later.
`client_ref` is the cross-boundary idempotency identifier used so repeated submission can
represent the same intended transaction instead of a new order.

The POS client does not become the final authority for shared business state merely because
it can operate offline.

A queued sale is replayed as a fact (`origin: offline_replay`), not a new request: if stock ran out
meanwhile, the server still records the order and payment and opens a reconciliation task for the
shortfall ([TradingWEB ADR-0001](https://github.com/Jasonatafricanow/TradingWEB/blob/main/docs/adr/ADR-0001-offline-sale-is-a-fact.md)).
If the server refuses it for another reason (for example a price change), the till keeps it as
`needs_reconcile` instead of letting it fall out of the books. Against an older server that does not
know the two new fields, the till retries once without them, so sales still sync where stock covers them.
After upgrading, sales that an older till had parked as oversold go back into the queue and are
replayed as facts on the next sync; nobody has to press Retry. **Upgrade the TradingWEB server first**:
if the till upgrades before the server, those sales are refused once more and wait in `needs_reconcile`
for a manual retry each.

## Hardware abstraction

The repository separates scanner and receipt/printing concerns from checkout logic:

```text
src/hardware/scanner/
src/hardware/printer/
```

The implementation contains adapters for camera/HID/BLE/TCP/system-print related paths.
The public repository and CI do **not** by themselves prove compatibility with every
physical scanner or printer model. See `docs/` for the current contracts and compatibility
notes.

## Authentication and local controls

- application tokens use `expo-secure-store` rather than ordinary application storage;
- staff/manager PIN flows include local rate/lockout behavior;
- sensitive local activity records include a hash-chain integrity mechanism;
- server connections were later hardened to require HTTPS.

The local PIN representation in the current codebase is an application control, not a
claim of server-grade password storage or hardware-backed credential security. Production
deployment should be judged together with TradingWEB's server-side authentication and the
actual device threat model.

## Verification

The GitHub Actions quality gate runs on Windows and currently executes:

```text
npm ci
npm run typecheck
npm test
npm run lint
npm run i18n:check
npm run bundle:android
```

This verifies TypeScript/build/test/lint/native-bundle integration. It does not substitute
for physical-device or long-duration store testing.

Local development:

```bash
npm ci
npx expo start
```

Native builds:

```bash
npx expo run:android
npx expo run:ios
```

## Implemented application surfaces

The source tree contains checkout/cart flows, product/customer/order views, staff/shift
state, offline/pending synchronization, scanner handling, receipt/printing abstractions and
a TradingWEB API adapter.

Useful entry points:

- `docs/BACKEND_API.md` — server contract;
- `docs/设备兼容矩阵.md` — hardware compatibility notes;
- `src/api/` — mock and TradingWEB adapters;
- `src/hardware/` — scanner/printing boundaries;
- `src/stores/` — persisted client state.

## Scope / non-claims

The repository does not by itself establish:

- parity with Shopify POS as a product;
- production operation across a fleet of stores;
- successful validation with every advertised printer/scanner transport;
- payment-network certification;
- long-duration offline recovery under real store load;
- that a successful Android bundle implies physical hardware compatibility.

The useful engineering evidence is narrower: offline/pending state, idempotent server
handoff, hardware abstraction, client security controls and an automated mobile quality
gate.

## Stack

React Native 0.79 · Expo SDK 53 · TypeScript · Zustand · Vitest/Jest

MIT — see [LICENSE](LICENSE).
