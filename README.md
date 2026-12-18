# QLess

A responsive React web app and Express API for the campus ordering proposal in [QLess.md](QLess.md). The payment simulator uses fictitious funds only.

## Run locally

Use Node 24 or newer and npm. Run these commands from the repository root.

```sh
npm ci
npm run preview-demo
```

The demo launches a disposable, single-node MongoDB replica set, seeds five shops, and starts the API at http://localhost:4000/api. The first launch downloads a MongoDB binary. Stop with Ctrl+C to discard the data. No Atlas credentials or gateway account are needed.

Open [QLess](http://localhost:5173). Use **Sign in** to choose a demo role. Try **Student** and **Kitchen** in different browser profiles for live updates. Order a burger at Campus Bites to use the default kitchen account. The demo student starts with ₹450 and PIN 1234. Use the guest checkout for a separate simulated payment flow. The order QR is private. If a camera is unavailable, expand the pickup code below it and paste its contents into QR collection.

The landing page sample is a standalone simulation. The rest of the app uses the server and Socket.IO through Vite’s same-origin proxy. Demo role login is enabled only in the disposable demo server. Running npm run demo alone starts just the demo backend. Use npm run web for the frontend and npm run build to produce client/dist. Serve the build with browser-history fallback and proxy /api and /socket.io to the server, including WebSocket upgrades.

The console prints a random password for all demo accounts and a test PIN. Use student@campus.test, admin@campus.test, counter@campus.test, kitchen@campus.test or owner@campus.test. The kitchen and owner accounts belong to Campus Bites. The accounts owner2 through owner5 manage the other shops. New registrations start at zero.

For persistent development, copy .env.example to .env, supply a MongoDB replica-set URI and a random JWT_SECRET of at least 32 characters. Use a dedicated development database. Run npm run seed once against an empty database, then npm run dev. Set SIMULATED_GATEWAY=true only for local fictitious payments. Production mode disables this path. No real payment processor is connected.

## API conventions

- All paths below are relative to /api. Send JSON, including {} for empty POSTs. Errors have a code and sometimes details or validation issues.
- Browser clients must use credentials: include and match CLIENT_ORIGIN. Use localhost consistently across frontend and API. Log in separately in different browser profiles to demo different roles.
- Money uses integer paise. Times are Unix milliseconds. Shop hours use minutes after midnight in Asia/Kolkata. Pickup deadlines are spaced ten minutes apart.
- Send a fresh Idempotency-Key (UUID v4) for each new checkout or deposit request. Reuse it only for retries of the same operation. Refresh the order after a retry to see its latest status.
- The shared schemas and types are in [shared/src/index.ts](shared/src/index.ts). The HTTP implementation is in [server/src/app.ts](server/src/app.ts).

## Try a complete order

1. POST /auth/login with email and password. Preserve the session cookie. POST /auth/challenge with email and purpose (register or recover), then POST /auth/register or /auth/recover with email, password, a four-digit string pin and the six-digit code. The local simulator shows the code in a demo inbox. Codes expire after ten minutes or five failed attempts. GET /me returns shop memberships. Logout and recovery revoke existing sessions on all devices.
2. POST /wallet/intents with {"amountPaise":10000} and an idempotency key. In demo mode POST /simulator/:intentId/pay with {} using the intent's _id. GET /wallet shows balancePaise, studentQr and ledger. A counter session can instead POST /counter/topup with studentQr, amountPaise and an idempotency key.
3. GET /shops and GET /shops/:shopId/menu. POST /shops/:shopId/quote with {"items":[{"itemId":"<menu UUID>","quantity":1,"pricePaise":1500}]}. Copy the actual menu price. The response includes available deadlines for the whole cart. GET /shops/:shopId/slots returns capacity for each deadline.
4. POST /shops/:shopId/orders with the quoted items, a numeric deadline, pin and an idempotency key. Save _id and pickupCode. On SLOT_UNAVAILABLE, offer details.alternatives and request a new selection. GET /orders lists recent purchases. GET /orders/:orderId returns current status and an estimated ready time.
5. In the kitchen session, GET /shops/:shopId/queue. PATCH /shops/:shopId/orders/:orderId with {"status":"PREPARING"} followed by {"status":"READY"}. GET /shops/:shopId/board lists ready tokens publicly. Encode the order ID and pickupCode together in the eventual QR.
6. PATCH the same order with {"status":"COLLECTED","pickupCode":"<private code>"}. A second scan fails. Before Ready, staff can instead send CANCELLED_BY_STAFF and a reason to reverse the entire purchase. Ready orders expire ten minutes after the later of the original deadline and Ready time.

### Visitor demo

POST /shops/:shopId/guest with items and deadline plus a random UUID v4 idempotency key. Keep the returned trackingKey private. The hold lasts up to two minutes. Call the simulator payment route with intentId. Read GET /guest/:intentId with X-Tracking-Key. A late payment is marked REFUNDED. Guest tracking uses REST. Do not expose the simulator on a public network.

### Operations

- Campus admins POST /shops using the shop schema and an existing ownerEmail. Use GET /admin/dashboard for today's shop sales and wallet flows.
- Owners POST /shops/:shopId/staff with an existing account's email. Reconnect the staff socket after assignment. PATCH /shops/:shopId/settings revises throughput inputs. GET /shops/:shopId/dashboard shows current settings, slots, sales, preparation times and audit activity.
- Owners POST /shops/:shopId/menu with name, category, pricePaise, prepWeight and available. PATCH /shops/:shopId/menu/:itemId updates fields. Kitchen staff may toggle availability. Unavailable items remain in the kitchen menu.
- PATCH /shops/:shopId/capacity accepts {"action":"pause","paused":true}, {"action":"behind","slots":2,"percent":40} or {"action":"boost","deadline":123,"points":5}. Use an actual future deadline. Set percent or points to zero to clear an adjustment.

### Socket.IO

Connect to the server origin with credentials. Wait for subscribed, then load current REST state. Repeat after reconnect. Public events slot:update, board:ready and menu:update identify the shop. Private events include order:status, wallet:update, delay:notice, queue:update and order:arrived. Queue and slot refresh hints are grouped over 200 ms. Direct order notifications are immediate after commit. Background expiry and delay checks run every 15 seconds.

## Verification and limits

Run npm run check to typecheck and run Vitest on isolated replica-set data. The tests include simultaneous purchases against one balance, a 40-way race for four orders and 40 successful purchases across ten deadlines. The latter measures HTTP latency and the delay between creating each order inside its transaction and receiving its event on one kitchen socket. These local burst measurements exclude internet latency, browser rendering and sustained load.

The service uses a per-shop queue plus a transactional database write to serialize conflicting admissions. Different shops can proceed independently. Wallet writes protect against simultaneous spending across shops. Capacity learning uses three consecutive busy ten-minute intervals. It is an estimate based on order status timestamps and still needs calibration against shop observations.

## Demo and verification

Visit [Lunch rush lab](http://localhost:5173/rush), or open QLess-Demo.html directly in a browser for an offline demonstration. Run npm run build to regenerate it. The simulation uses synthetic arrivals and kitchen speeds. Compare identical demand across three policies. Inspect customer 98 at the default settings, toggle the kitchen slowdown and compare five seeds. Review unserved demand and total time alongside physical wait. The offline file contains no real accounts or orders.

Run npm run gate with Chrome installed. It type-checks the code, runs isolated API, scheduler and simulation tests, builds the production assets, starts a disposable database and server and checks customer, guest, shop, counter and admin workflows. Browser checks cover reconnect, QR contents via manual paste, cash discrepancies, responsive layouts and the offline demo. Load checks include five waves totalling 120 orders across three shops with one kitchen subscriber. Test hosted latency, real devices, camera access and sustained campus demand before a pilot.

## Deployment configuration

The Dockerfile builds the site and serves the app, API and Socket.IO together on port 4000. Use a persistent Node process with a MongoDB replica set. Put HTTPS in front of it with WebSocket upgrades. Set NODE_ENV=production, CLIENT_ORIGIN to the exact HTTPS origin without a trailing slash, MONGODB_URI, COLLEGE_DOMAIN, a random JWT_SECRET of at least 32 characters and SIMULATED_GATEWAY=false. Secure mode requires MAIL_RELAY_URL and MAIL_RELAY_TOKEN. The relay must accept HTTPS POST requests with bearer authentication and a JSON object containing email, purpose, code and expiresInSeconds. Only a successful response indicates acceptance by the relay. Keep all secrets outside the image.

Provision an initial administrator through the database after verifying the campus account. Do not publish the local simulator or seed a live database with test accounts. Online payments and visitor checkout are disabled in secure mode. Review campus approvals, payment integration and retention before accepting funds. This deployment targets a single process. Coordinate jobs, session events and rate limits before scaling across multiple instances.

Artwork details are in [ARTWORK.md](client/ARTWORK.md).
