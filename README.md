# QLess

**Adaptive pre-ordering and workload-based queue management for campus food shops.**

QLess lets students and campus visitors browse open shops, compare prices and live kitchen load, reserve a 10-minute pickup deadline, pay ahead, and track preparation in real time from a browser—without installing an app. Each shop manages its own menu, staff, capacity controls, and pickup queue while QLess prevents slot overload and adapts throughput estimates from actual busy periods.

Read the [six-page Phase 1 report](docs/QLess_Phase_1_Report.pdf) for a sample order, shop availability, staff permissions, privacy controls and launch requirements. The [implementation notes](docs/phase-1.md) link each change to the code and its checks.

> **Demo note:** The local demo persists data in `.qless-db`, displays verification codes and simulates payments. Use fictitious data only. The Render blueprint is a demo. See the [Phase 1 release checklist](docs/phase-1-release.md) for deployment checks and test status.

---

## Table of Contents

- [System Architecture](#system-architecture)
- [User Roles & Capabilities](#user-roles--capabilities)
- [Core Workflows & Diagrams](#core-workflows--diagrams)
  - [1. Ordering & Guest Checkout Flow](#1-ordering--guest-checkout-flow)
  - [2. Order Lifecycle & Grace Period](#2-order-lifecycle--grace-period)
  - [3. Workload Scheduling & Overload Protection](#3-workload-scheduling--overload-protection)
  - [4. Adaptive Capacity Learning](#4-adaptive-capacity-learning)
  - [5. Wallet Ledger, Refunds & Counter Reconciliation](#5-wallet-ledger-refunds--counter-reconciliation)
- [Lunch Rush Simulation Lab](#lunch-rush-simulation-lab)
- [Repository Structure](#repository-structure)
- [API & Socket.IO Reference](#api--socketio-reference)
- [Security & Reliability Controls](#security--reliability-controls)
- [Running Locally & Multi-Device Demo](#running-locally--multi-device-demo)
- [Production Deployment](#production-deployment)
- [Testing & Verification](#testing--verification)

---

## System Architecture

```mermaid
flowchart LR
  subgraph Client["Client (React 18 + Vite + TypeScript)"]
    UI["Customer, Staff, Counter & Admin Views"]
    RQ["TanStack Query + Session Cart"]
    QR["QRCodeSVG & Camera Scanner"]
    SC["Socket.IO Client"]
    SimUI["Rush Lab & Offline Demo"]
  end

  subgraph Shared["@qless/shared"]
    Zod["Zod Schemas & Catalog"]
    Eng["schedule / observe / learn / estimates"]
    Rush["3-Policy Rush Replay Engine"]
  end

  subgraph Server["Server (Express 5 + Socket.IO + Node 24)"]
    API["REST API (/api/*)"]
    Auth["Cookie JWT + bcrypt + PIN Lock + CSRF Origin Check"]
    Tx["serialize() + lockShop() + once() Idempotency"]
    Live["Socket.IO Rooms (user:*, staff:*, public)"]
    Tick["15s Background Job (expiry, delays, learning, callbacks)"]
  end

  subgraph DB["MongoDB Replica Set (Mongoose ACID Transactions)"]
    Col["users, shops, menu, orders, intents, ledger, receipts, counters, audit, challenges, campus, requests"]
  end

  subgraph Ext["External / Mode-Dependent"]
    Relay["HTTPS Mail Relay (production)"]
    Sim["Local Payment & Inbox Simulator (demo/dev)"]
  end

  UI --> RQ
  UI --> QR
  UI --> SimUI
  RQ -->|REST JSON + Idempotency-Key| API
  SC <-->|WebSocket / Polling| Live
  Client --> Shared
  Server --> Shared
  API --> Auth --> Tx --> DB
  Tick --> DB
  Tick --> Live
  API -->|verification codes| Relay
  API -->|SIMULATED_GATEWAY=true| Sim
```

---

## User Roles & Capabilities

| Role | Access Path | Key Capabilities |
| :--- | :--- | :--- |
| **Student** | `/signin` -> `/home`, `/shops`, `/cart`, `/orders`, `/history`, `/wallet`, `/profile` | Register with college email + 6-digit code + 4-digit PIN, fund wallet (online simulator or counter QR), compare shops, book slots, check in (`I'm at the counter`), track live status, reorder at current prices, apply to run a shop. |
| **Visitor (Guest)** | `/shops`, `/cart`, `/guest/:id#trackingKey` | Browse freely without an account, place one order per checkout with a 2-minute capacity hold, pay via simulated gateway, retain an unpredictable fragment-keyed recovery link. |
| **Kitchen Staff** | `/staff/:shopId` | View shop queue grouped by deadline/acceptance time, advance `ACCEPTED -> PREPARING -> READY`, mark partial item units prepared or refund unprepared units, cancel with reason, toggle item stock, process walk-ins (with private student PIN dialog), scan or paste pickup QR, reissue lost student QRs, apply `Kitchen Behind` / `Pause` / `Boost`. |
| **Shop Owner** | `/staff/:shopId` (all tabs + `Reports`) | All kitchen actions plus menu CRUD & dish archiving, kitchen team invitations/removals, hours/throughput/basket configuration, emergency shop closure, learning trend review, and guest refund retry/fail simulation. |
| **Counter Staff** | `/counter` | Scan or paste student identity QR, record cash deposits with handling/wait timings, reconcile physical cash drawer against recorded daily cash credits. |
| **Campus Admin** | `/admin` | Approve/reject shop applications, onboard shops, manage campus-wide wallet/daily deposit limits, invite staff and revoke roles, suspend/reinstate shops, inspect consolidated shop metrics, wallet variance, cash counts, and audit trails. |
| **Public Board** | `/board/:shopId` | Displays shop name and `READY` tokens only (no customer names or order details); tokens disappear immediately on collection, expiry, or closure. |

---

## Core Workflows & Diagrams

### 1. Ordering & Guest Checkout Flow

```mermaid
sequenceDiagram
  autonumber
  actor C as Customer (Student or Guest)
  participant Web as React Client
  participant API as Express API
  participant DB as MongoDB Transaction

  C->>Web: Add items from one shop & open Cart
  Web->>API: POST /api/shops/:id/quote {items}
  API-->>Web: Validated prices, total weight, feasible slots & cross-shop alternatives

  alt Student Wallet Checkout
    C->>Web: Select 10-min deadline + enter 4-digit PIN
    Web->>API: POST /api/shops/:id/orders (Idempotency-Key)
    API->>API: Verify PIN (lock 5 min after 3 failures)
    API->>DB: serialize(shopId) + lockShop + check slot + debit balance + ledger + seq token + order + audit
    DB-->>API: Committed Order + HMAC pickupCode
    API-->>Web: 201 Receipt -> /orders/:id
  else Guest Checkout (when simulator enabled)
    C->>Web: Select 10-min deadline & Reserve
    Web->>API: POST /api/shops/:id/guest (UUID Idempotency-Key)
    API->>DB: lockShop + check slot + insert 2-min PENDING Intent
    DB-->>API: intentId + HMAC trackingKey
    API-->>Web: 201 -> /guest/:intentId#trackingKey
    C->>Web: Complete payment (or fail / delay)
    Web->>API: POST /api/simulator/:intentId/pay
    API->>DB: Verify hold unexpired & items available -> issue Order (or REFUNDED if late/unavailable)
  end
```

### 2. Order Lifecycle & Grace Period

```mermaid
stateDiagram-v2
  [*] --> ACCEPTED: Atomic checkout / guest payment settled
  ACCEPTED --> PREPARING: Staff starts preparation
  ACCEPTED --> CANCELLED_BY_STAFF: Staff cancels (with reason) or Emergency closure
  PREPARING --> READY: Staff marks ready (sets expiresAt = max(now, deadline) + 10m)
  PREPARING --> CANCELLED_BY_STAFF: Staff cancels remaining items (with reason)
  READY --> COLLECTED: Single-use HMAC QR verified before expiresAt
  READY --> EXPIRED: 15s background job after expiresAt (no refund)
  READY --> CANCELLED_BY_STAFF: Emergency closure with refundReady=true
  COLLECTED --> [*]
  EXPIRED --> [*]
  CANCELLED_BY_STAFF --> [*]
```

- **Private pickup QR vs. public token:** Orders issue a daily shop-scoped token (e.g., `CB-001`) for public boards and a separate HMAC-signed `pickupCode` (encoding `orderId` and `pickupVersion`) for handover. Reissuing a lost QR increments `pickupVersion`, logs `REPLACE_QR` in the audit trail, and immediately invalidates the old QR.
- **Offline safety:** When the browser goes offline or the Socket.IO connection drops, the client displays a reconnecting banner, blocks new checkouts (`!online`), and automatically refetches `/shops`, `/slots`, and `/quote` once reconnected before re-enabling purchases.

### 3. Workload Scheduling & Overload Protection

Every menu item carries an integer `prepWeight` (1 point ≈ 1 estimated minute of active preparation by 1 worker). Scheduling logic lives in [shared/src/engine.ts](shared/src/engine.ts).

```mermaid
flowchart TD
  Start["Slot Inputs: throughput, boosts, reductions, orders, active holds, now"] --> Base["base = floor(throughput * 0.8) + boosts[deadline]"]
  Base --> Cap["capacity = floor(base * (100 - reductions[deadline]) / 100)"]
  Cap --> Overdue["Sum unfinished(order) for ACCEPTED/PREPARING orders with deadline <= now -> backlog"]
  Overdue --> Carry["First upcoming slot deducts carry = backlog; effective = max(0, capacity - carry)"]
  Carry --> Time["Compute cumulative slack per slot using timeFraction = min(1, (deadline - now) / 10m)"]
  Time --> Backward["Backward pass: slot.remaining = max(0, min(effective - used - reserved, downstream_slack))"]
  Backward --> Check{"Cart weight <= remaining?"}
  Check -->|Yes| Admit["Slot offered at checkout"]
  Check -->|No| Next["Suggest next feasible slot or cross-shop alternative"]
```

- **Confirmed bookings stay protected:** If a manual reduction (`Kitchen Behind`) or carry-over backlog pushes `used + reserved + carry > capacity`, all existing bookings are preserved, `excess > 0` triggers a staff alert, new bookings for that slot are blocked, and `delays()` notifies affected customers via `delay:notice`.
- **No double-counting:** Elapsed time within the current 10-minute slot scales available capacity via `timeFraction`; confirmed item completions (`done`) reduce `unfinished(order)` immediately; full cancellations of partially prepared orders record `o.spent` so completed work stays booked while unused work is released.

### 4. Adaptive Capacity Learning

```mermaid
flowchart LR
  Tick["15s tick() checks shops with !paused and learningSince <= now - 30m"] --> Observe["observe(): inspect 3 consecutive 10-min windows"]
  Observe --> Filter{"Continuous active work, no cancellations, valid PREPARING->READY spans <= 30m?"}
  Filter -->|No| Slide["Advance learningSince by 10m; retain estimate"]
  Filter -->|Yes| Learn["learn(): target = 0.7 * previous + 0.3 * mean(samples)"]
  Learn --> Clamp["Clamp to ±10% per update and [minThroughput, maxThroughput]"]
  Clamp --> Audit["Save throughput + LEARN audit entry"]
```

- Collection/customer arrival delays do not enter `observe()`.
- In [Capacity.tsx](client/src/Capacity.tsx), if the latest 3 learning updates each diverge from the previous rate by more than 15%, QLess flags the shop to review staffing and dish weights.

### 5. Wallet Ledger, Refunds & Counter Reconciliation

```mermaid
flowchart LR
  subgraph Funding["Wallet Credits (within limits: Rs 2,000 balance / Rs 1,000 daily)"]
    Online["Online Intent -> Signed Webhook -> deposit('online')"]
    Cash["Counter Scan Student QR -> deposit('cash', handlingMs, waitMs)"]
  end

  subgraph Ledger["Append-only Ledger + Atomic User Balance (integer paise)"]
    Purchase["Checkout -> conditional debit + 'purchase' entry"]
    Refund["Staff Partial/Full Refund -> credit + 'refund' entry (bypasses deposit limits)"]
  end

  subgraph Guest["Guest Intent Refund State Machine"]
    GP["PENDING refund reserved on order"] -->|tick / complete| GC["COMPLETED (updates intent.refunded <= intent.amount)"]
    GP -->|simulator fail| GF["FAILED"]
    GF -->|owner retry| GP
  end

  Online --> Ledger
  Cash --> Ledger
  Ledger --> Recon["Admin Report: cash, online, outstanding balances, variance vs ledger, CASH_COUNT drawer diffs"]
```

---

## Lunch Rush Simulation Lab

Available at `/rush` ([Rush.tsx](client/src/Rush.tsx), [Journey.tsx](client/src/Journey.tsx)) and compiled into the standalone offline file [QLess-Demo.html](QLess-Demo.html):

- **Shared arrival stream:** Replays identical synthetic arrivals across 3 shops (`Campus Bites`, `The Coffee Corner`, `Spice Station`) under **Walk-in**, **Fixed slots**, and **QLess** (using the real `schedule`, `observe`, and `learn` functions from `@qless/shared`).
- **Toggles & multi-seed batching:** Adjust customer count (`40`, `100`, `150`, `250`), random seed, 5-seed comparison, and 7 disruption toggles (`Lunch rush`, `Slow cash payments`, `Pickup delay`, `Kitchen delay`, `Sold out`, `Staff shortage`, `Suggest other shops`).
- **Metrics reported:** Median & 95th-percentile physical counter wait, peak crowd, mean request-to-handover, mean checkout-to-ready, % ready by deadline, orders collected, refusals, abandonments, stock-outs, still waiting, total unserved demand, and throughput estimation error.
- **Individual replay & exception rehearsal:** Inspect any single customer's timeline across all 3 policies and rehearse token-only refusal, lost receipt replacement, old-QR rejection, and double-scan blocking.

---

## Repository Structure

```text
QLess/
├── shared/src/
│   ├── index.ts          # Shared Zod schemas (login, register, item, shop, cart, booking, checkout) & TS types
│   ├── engine.ts         # schedule(), observe(), learn(), estimates(), IST midnight/businessDay helpers
│   ├── rush.ts           # Deterministic 3-policy lunch rush simulator
│   └── catalog.ts        # Default dishes and 5 seeded campus outlets
├── server/src/
│   ├── main.ts           # Production/dev entrypoint, env validation, 15s tick() scheduler
│   ├── demo.ts           # Disposable MongoMemoryReplSet + seed() launcher
│   ├── seed.ts           # Seeds 5 shops and demo accounts (admin, counter, owner1-5, kitchen, student)
│   ├── db.ts             # MongoDB connection, replica-set check, indexes, transaction(), lockShop(), audit()
│   ├── auth.ts           # Cookie JWTs, bcrypt hashing, HMAC signing, PIN attempt lockout, staff() guard
│   ├── identity.ts       # /auth/challenge, /auth/register, /auth/recover (6-digit codes + session revocation)
│   ├── commerce.ts       # serialize(), once() idempotency, deposit(), quote(), place(), settle(), transition()
│   ├── payments.ts       # Signed webhook callback handler
│   ├── refunds.ts        # reverse() partial/full refunds, processRefund() guest state machine
│   ├── exceptions.ts     # /orders/:id/adjust (finish/refund item units) & /close (emergency closure)
│   ├── operations.ts     # /popular, /campus, /shop-requests, /admin/*, /orders/:id/arrival, reporting metrics
│   ├── scheduling.ts     # Re-exports @qless/shared engine + MongoDB availability() query
│   ├── live.ts           # Socket.IO room auth, 200ms coalesced shop hints, immediate order/delay events
│   └── app.ts            # Express router, helmet CSP, CORS, rate limiters, guest/simulator routes, tick()
├── server/test/
│   ├── scheduling.test.ts
│   ├── rush.test.ts
│   ├── api.test.ts
│   └── browser.ts
├── client/src/
│   ├── main.tsx          # Router, auth/recovery UI, Socket.IO reconnect/invalidation, Profile
│   ├── common.tsx        # QueryClient, fetch wrapper, currency/IST time formatters, Quantity, Photo, Logo
│   ├── Landing.tsx       # Landing page, HeroDemo, MiniDemo, footer legal/info dialogs
│   ├── Customer.tsx      # Discover, MenuPage, Cart/Checkout, Orders, Track, WalletPage
│   ├── Staff.tsx         # Kitchen queue, Camera/paste QR Scan, Menu & stock, Capacity controls, Walk-in, Counter, Admin, Board
│   ├── Capacity.tsx      # Adaptive learning trend, disagreement flag, owner kitchen config & basket calculator
│   ├── Adjust.tsx        # Reusable modal Editor, item prep/refund Adjust, Emergency Close
│   ├── Reports.tsx       # Operations metrics, refund journal, team & user management, dish editor, Visitor QR
│   ├── Rush.tsx          # Lunch rush interactive lab + 5-seed comparison + JSON download
│   ├── Journey.tsx       # Single-customer timeline comparison + pickup exception rehearsal
│   └── offline.tsx       # Standalone bundle entry for QLess-Demo.html
├── client/tests/
│   ├── flows.mjs         # Playwright E2E across all roles & offline reconnect
│   ├── visual.mjs        # Viewport overflow & hero layout assertions (320px - 1440px)
│   └── offline.mjs       # Offline QLess-Demo.html verification
├── Dockerfile
├── .env.example
└── QLess.pdf             # Original hackathon proposal specification
```

---

## API & Socket.IO Reference

All HTTP routes are mounted under `/api` and require `Content-Type: application/json` for non-GET requests. Monetary amounts are integer paise; shop hours are minutes past midnight in `Asia/Kolkata`.

<details>
<summary><strong>REST Endpoints Summary</strong></summary>

- **Health & Session:** `GET /health`, `GET /me`, `GET /session`, `POST /auth/demo` *(demo only)*, `POST /auth/login`, `POST /auth/logout`, `POST /auth/challenge`, `POST /auth/register`, `POST /auth/recover`
- **Public Discovery & Board:** `GET /campus`, `GET /popular`, `GET /shops`, `GET /shops/:shopId/menu`, `GET /shops/:shopId/slots`, `POST /shops/:shopId/quote`, `GET /shops/:shopId/board`
- **Student Orders & Wallet:** `GET /wallet`, `GET /orders`, `GET /orders/:orderId`, `POST /shops/:shopId/orders` *(requires `Idempotency-Key`)*, `POST /orders/:id/arrival`
- **Guest & Simulator (`SIMULATED_GATEWAY=true`):** `POST /wallet/intents`, `POST /shops/:shopId/guest`, `GET /guest/:intentId` *(requires `X-Tracking-Key`)*, `POST /simulator/:intentId/pay|fail|delay`, `POST /simulator/webhook`, `POST /simulator/refund/:orderId/:refundId`
- **Staff & Owner (`owner` / `kitchen`):** `GET /shops/:shopId/queue`, `PATCH /shops/:shopId/orders/:orderId`, `POST /shops/:shopId/orders/:orderId/adjust`, `POST /shops/:shopId/orders/:orderId/reissue`, `POST /shops/:shopId/walkin`, `PATCH /shops/:shopId/capacity`, `POST /shops/:shopId/menu`, `PATCH /shops/:shopId/menu/:itemId`, `PATCH /shops/:shopId/settings`, `GET /shops/:shopId/staff`, `POST /shops/:shopId/staff`, `DELETE /shops/:shopId/staff/:member`, `POST /shops/:shopId/close`, `GET /shops/:shopId/dashboard`, `GET /shops/:shopId/report`
- **Counter:** `GET /counter/today`, `POST /counter/topup` *(requires `Idempotency-Key`)*, `POST /counter/count` *(requires `Idempotency-Key`)*
- **Admin & Applications:** `POST /shop-requests`, `GET /admin/requests`, `POST /admin/requests/:id`, `POST /shops`, `PATCH /admin/shops/:id`, `PATCH /admin/settings`, `GET /admin/people`, `PATCH /admin/people/:id`, `GET /admin/dashboard`, `GET /admin/report`

</details>

- **Socket.IO events:**
  - Public: `subscribed`, `slot:update`, `board:ready`, `menu:update`, `shops:changed`
  - User-scoped (`user:<userId>`): `order:status`, `wallet:update`, `delay:notice`
  - Staff-scoped (`staff:<shopId>`): `queue:update`, `order:arrived`

---

## Security & Reliability Controls

See [data controls and recovery](docs/data-controls.md) for the retention inventory, account deletion reviews, operator steps and restore test. Users submit requests under Security. Campus administrators review them under Campus overview.

See [staff invitations and administrator MFA](docs/staff-access.md) for the role matrix, API migration and manual checks. Registered staff accept an invitation in Profile before receiving permissions. Outside demo, administrators must confirm an authenticator code before starting a session.

- **Authentication & PINs:** Passwords and 4-digit PINs are hashed with `bcrypt`. Three wrong PIN attempts lock ordering for 5 minutes (`429 PIN_LOCKED`). Recovery and logout increment `user.version`, invalidating prior JWT cookies and disconnecting active user sockets.
- **Transport & CSRF:** HTTP-only `sameSite: "lax"` cookies (`secure: true` in production), `helmet()` CSP headers (configured for `'wasm-unsafe-eval'` and `zxing-wasm` for client-side QR camera scanning), `Origin` validation, and strict Zod `.strictObject()` input parsing.
- **Concurrency & Idempotency:** All slot-mutating writes serialize per shop (`serialize(shopId)`) and acquire an optimistic write lock (`lockShop`) inside MongoDB replica-set transactions. Checkout, walk-ins, deposits, cash counts, adjustments, closures, and top-ups require an `Idempotency-Key` bound to the SHA-256 hash of the request payload via `once()`.
- **Timezones:** Business dates and shop opening minutes use `Asia/Kolkata` (`UTC+05:30`); timestamps are stored in UTC epoch milliseconds.

---

## Running Locally & Multi-Device Demo

Requires **Node.js 24+** and **npm**.

```sh
npm ci
npm run preview-demo
```

- Client dev server: `http://localhost:5173`
- API + Socket.IO server: `http://localhost:4000`
- Use **Sign in** -> **Demo accounts** (`student`, `kitchen`, `owner`, `counter`, `admin`) in separate browser profiles for live multi-role testing. Default demo student starts with `₹450` and PIN `1234`.

### Verify an email address locally

For real registration and password reset, follow [the inbox testing guide](docs/email-verification.md). Set the provider and its credentials in the private project `.env` and run `npm run preview-verified`. Open [the verification app](http://127.0.0.1:4100/signin). The separate demo on port 5173 still uses simulated codes. To populate the running verified preview with the five [sample shops](docs/email-verification.md#optional-sample-shops) and their menus, run `npm run import:shops` in a second terminal.

### Persistent local development

Copy [.env.example](.env.example) to `.env`. Use a dedicated, empty development replica-set database, a 32+ character `JWT_SECRET`, your test email domain and a mail provider. Use `npm run preview-demo` for sample accounts and simulated codes. For development with real verification, run the following in separate terminals.

```sh
npm run dev    # backend on :4000
npm run web    # frontend on :5173
```

### Multi-device HTTPS demo (with phone camera QR scanning)

Browser camera access requires HTTPS on non-localhost devices:

```sh
npm run build
cloudflared tunnel --url http://127.0.0.1:4000
# Copy the https://*.trycloudflare.com URL into CLIENT_ORIGIN:
SERVE_WEB=true CLIENT_ORIGIN=https://<your-tunnel-url> npm run demo
```

---

## Production Deployment

The [Dockerfile](Dockerfile) builds `client/dist` and serves the static app, API, and Socket.IO together on port `4000` (`NODE_ENV=production`).

The checked-in Render blueprint explicitly runs a demo. Use separate origins, secrets and databases for staging and live deployments. Before starting an existing database, read the [migration checks](docs/phase-1.md#database-migration).

Required environment variables in production (`NODE_ENV=production`):

- `QLESS_ENV=live` or `QLESS_ENV=staging`
- `DEMO_MODE=false` and `ALLOW_ROLE_REGISTRATION=false`
- `MONGODB_URI` — MongoDB Atlas (or replica set) connection string
- `JWT_SECRET` — Random secret of at least 32 characters
- `MFA_ENCRYPTION_KEY` — Separate random 32-byte key encoded as 64 hexadecimal characters per environment. Follow the [MFA migration procedure](docs/phase-1-release.md#existing-hosted-accounts) before starting an existing hosted database.
- `CLIENT_ORIGIN` — Exact `https://` origin without a trailing slash
- `COLLEGE_DOMAIN` — Allowed student email domain (e.g. `campus.edu`)
- `SIMULATED_GATEWAY=false` — Production blocks `SIMULATED_GATEWAY=true`
- Set `RESEND_API_KEY` and `RESEND_FROM`, or configure `MAIL_RELAY_URL` & `MAIL_RELAY_TOKEN` for an HTTPS endpoint accepting `POST` with `Authorization: Bearer <token>` and `{ email, purpose, code, expiresInSeconds }`

> For the first administrator, verify a registered campus account and use a controlled operator-approved role assignment. Require authenticator enrollment at sign-in. Use invitations for subsequent grants. Never seed a live database.

---

## Testing & Verification

| Command | Scope |
| :--- | :--- |
| `npm run check` | TypeScript (`tsc --noEmit`) + Vitest tests across scheduling math, 3-policy simulation invariants, 40-way checkout concurrency races, 120-order multi-shop bursts, Socket.IO latency, PIN lockout, email recovery, partial refunds, closures, and cash reconciliation. |
| `npm run test:restore` | Restores a stopped synthetic MongoDB replica into a fresh directory and checks records, indexes, wallet balance and a new transaction. |
| `npm run build` | Type-checks client, builds `client/dist`, and generates standalone `QLess-Demo.html`. |
| `node --import tsx server/test/browser.ts` | End-to-end Playwright flows across all roles (`flows.mjs`) and 6-viewport responsive checks (`visual.mjs`, `320px`–`1440px`). |
| `node client/tests/offline.mjs` | Verifies `QLess-Demo.html` runs completely offline with zero HTTP requests across 5 viewport widths. |
| `npm run gate` | Runs `check`, `build`, `browser.ts`, and `offline.mjs` sequentially. |

---

## Artwork

Attribution and asset details for menu and hero imagery are documented in [client/ARTWORK.md](client/ARTWORK.md).
