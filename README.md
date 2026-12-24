# TradingWEB POS

[![quality](https://github.com/Jasonatafricanow/TradingWEB-POS/actions/workflows/quality.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB-POS/actions/workflows/quality.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Expo](https://img.shields.io/badge/Expo-SDK%2053-000020?logo=expo&logoColor=white)
![React Native](https://img.shields.io/badge/React%20Native-0.79-61DAFB?logo=react&logoColor=black)

[LLM Reading Guide (`llms.txt`)](llms.txt)

**The offline-resilient in-store register for [TradingWEB](https://github.com/Jasonatafricanow/TradingWEB) — keeps ringing up customers when store Wi-Fi drops, and guarantees a network retry never becomes a second order.**

<p align="center">
  <img src="docs/images/offline-pos-sync.svg" width="880" alt="Online-only till failure vs TradingWEB POS client_ref idempotent offline queue and offline_replay fact sync">
</p>

<p align="center">
  <img src="docs/images/demo-mode.jpg" width="800" alt="TradingWEB POS built-in demo mode: staff PIN unlock, product register, and cart">
</p>
<p align="center"><sub>Built-in demo mode on fictional catalog and staff (Expo web phone viewport): staff PIN unlock, register, and cart.</sub></p>

---

## Why TradingWEB POS

| Pain Point on Fragile Store Tills | What TradingWEB POS Enforces |
| :--- | :--- |
| **Wi-Fi drop freezes the checkout line** | **Local offline pending queue.** Sales commit locally and sync once connectivity returns without halting the register. |
| **Network retries create duplicate orders** | **Cross-boundary `client_ref` idempotency.** Retrying an uncertain request always resolves to the same transaction on TradingWEB. |
| **Online stock sells out while offline, rejecting a real sale** | **Offline-fact replay (`origin: offline_replay`).** Real customer sales still book on the server and open a manager reconciliation task; edge rejections stay visible in `needs_reconcile` instead of vanishing. |
| **Scanner & thermal printer quirks tangle checkout code** | **Clean hardware adapters** under `src/hardware/{scanner,printer}/` (camera, HID, BLE, TCP, system print) decoupled from cart/shift state. |
| **Weak client storage on shared store tablets** | **Client security controls:** `expo-secure-store` tokens, PIN lockout rate-limits, hash-chained sensitive local logs, and mandatory HTTPS. |

---

## 30-Second Quickstart (Built-In Demo Mode)

```bash
npm ci
npx expo start    # choose "Demo mode" on the login screen -> fictional catalog & staff, zero backend needed
```

Native builds & full CI verification gate:

```bash
npm run typecheck && npm test && npm run lint && npm run i18n:check && npm run bundle:android
# Native targets: npx expo run:android | npx expo run:ios
```

---

## Honest Scope & Documentation

CI verifies TypeScript, tests, linting, i18n parity, and Android bundling, which does not substitute for physical scanner/printer or long-duration store field testing. Always **upgrade the TradingWEB server before the POS app** when rolling out offline-fact replay.

| Document | Contents |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | One-page module map, server contract, and known pitfalls |
| [docs/OFFLINE_SYNC_AND_BOUNDARIES.md](docs/OFFLINE_SYNC_AND_BOUNDARIES.md) | Full offline replay & server-first upgrade ordering, local security boundaries, and explicit non-claims |
| [docs/BACKEND_API.md](docs/BACKEND_API.md) | TradingWEB POS server API contract |
| [docs/设备兼容矩阵.md](docs/设备兼容矩阵.md) | Scanner and receipt printer compatibility matrix |

React Native 0.79 · Expo SDK 53 · TypeScript · Zustand · Vitest/Jest · MIT License ([LICENSE](LICENSE))
