# QLess
> Adaptive pre-ordering and queue management for campus food shops

Students often spend a short break standing in line to order, pay and collect food. QLess lets them compare campus shops, reserve a pickup time and follow preparation from a browser. Visitors can use the same website without installing an app or creating a student account.

## The operating model
Each shop manages its menu, staff and queue. The owner estimates how much food the kitchen can prepare. QLess refines that estimate during busy periods and accounts for unfinished work before offering more pickup times.

## What changes during a lunch rush
- Before checkout, a customer sees which shops can prepare the selected food soonest and at what price.
- At checkout, the shop confirms only work that fits. If a cart no longer fits, the customer chooses another time without entering a waitlist.
- After confirmation, kitchen delays change future availability. Existing customers keep their orders and receive updated estimates.
- At pickup, staff verify a single-use QR code. The public board shows ready tokens without customer names.

## What the hackathon will demonstrate
The central hypothesis is that workload-based scheduling can reduce physical waiting and missed pickup deadlines while preserving the number of customers served. A controlled rush simulation will compare three scheduling policies and report customers who could not book.

> Project status   /   Final proposed scope for the hackathon. The examples are illustrative. No performance results or official judging scores are claimed.

---
# Who uses QLess
> One campus can host any number of independently managed shops. Every shop has an owner account and its own operational records.

## Customer access
- Students register with a college email, sign in and set a four-digit ordering PIN. They can fund a campus wallet, place orders, view receipts and reorder at current prices.
- Visitors open the website from a campus or shop QR code. They can browse freely, pay for one order online and retain a private tracking link. No college credentials or wallet are required.
- Customers can use a phone or desktop browser. Installation is optional. Show a reconnecting banner when offline and block new purchases until the server confirms current availability.

## Staff and administration
- Shop owners invite staff, configure hours and throughput, manage menu items and prices, and view their own sales, preparation times and workload.
- Kitchen staff manage one shop’s live queue, availability, walk-ins, pickup scans, capacity changes and ordering pauses. Each action records the staff member and time.
- Counter staff scan a student identity QR to credit cash deposits. They reconcile the day’s cash against recorded credits.
- Campus administrators approve shops, assign access, inspect audit logs, manage campus-wide settings and review consolidated performance. Emergency closures require a reason and a refund record for every affected order.
- Public screens show only the shop name and ready tokens. Collection or expiry removes a token immediately.

## Shop onboarding
The owner enters hours, staff count, typical busy-period orders per ten minutes, a representative basket mix and item preparation estimates. The system previews initial bookable capacity. Owners can revise estimates and record temporary staffing changes without rewriting history.

---
# Ordering and collection
> A pickup time is a deadline. The kitchen can start earlier, and the customer sees both the booked time and the current estimate.

## 01   Find food and choose a shop
Search by item or browse open shops. Compare prices, workload and earliest pickup. Recalculate availability for the actual cart, including quantities. Each checkout belongs to one shop. Ordering elsewhere creates a separate order and token.

## 02   Review and confirm
Offer any feasible later deadline that day in ten-minute increments. Recheck the menu, price, shop status, remaining preparation time and capacity at checkout. Ask for confirmation if a price changes. Suggest the next slot that fits the whole cart. If none fits, show the next opening time.

## 03   Track the order
Successful checkout issues a shop-specific daily token such as CB-042 and a private pickup QR. Orders move from Accepted to Preparing, Ready and Collected. The kitchen groups work by deadline and uses acceptance time to break ties. Staff can mark an item unavailable immediately.

## 04   Collect or resolve an exception
Staff scan the QR and confirm collection once. The proposed ten-minute grace period starts at the later of the booked deadline and the Ready time. This protects customers whose meals finish early. Display the exact expiry time. Uncollected orders expire without a refund.

## Walk-ins and lost access
Staff can look up a student by campus ID. The student enters the PIN privately on a customer-facing screen. The order consumes the same capacity as an online order. Issue a printed pickup QR. If a student loses it, staff verify campus identity and log any replacement, invalidating the old QR.

> A public token helps customers find their order. Only a valid pickup credential or an audited recovery process authorizes handover.

---
# Learning shop capacity
> Each shop starts with an estimate. The system changes it gradually when busy periods provide evidence about actual throughput.

## Establish a common unit
Use one point for one estimated minute of active preparation by one worker. A shop can complete several points per minute through parallel work. Owners estimate each item separately. An order’s weight is the sum of item points multiplied by quantities, frozen at checkout.

## Worked example
An owner reports 15 typical orders per ten minutes. The representative basket averages four points, giving 60 points of estimated throughput. A starting safety factor of 80% makes 48 points bookable. Apply that factor only once.

## Observe work under demand
Measure points reaching Ready per ten minutes of active work. Use several consecutive busy intervals to smooth batches. Exclude idle periods, pauses, cancellations and intervals with missing or delayed status records. Count each item once. Collection time measures customer behavior and does not enter the estimate.

## Update future slots
After three qualifying intervals, blend 70% of the previous estimate with 30% of observed average throughput. If the observed average is 50, the estimate moves from 60 to 57. Round down after applying the safety factor to obtain 45 bookable points.

- Start with a maximum change of 10% per update and owner-configured bounds. Retain the estimate when evidence is sparse. Flag persistent disagreement for review.
- Show the estimate, sample count, last update and reason for changes. Record temporary overrides separately. Review item weights with staff when the menu or preparation process changes.

> The safety factor, sample threshold, smoothing weights and change limit are proposed trial settings. Validate them against demand spikes, quiet periods and staffing changes.

---
# Preventing overload
> The scheduler keeps confirmed work, temporary payment reservations and late work separate so that each consumes capacity once.

## Booking rule
Base points are the buffered throughput for the slot, adjusted for any authorized temporary increase. Effective capacity is the greater of zero and base points minus unfinished work carried in and manual reductions.

> Remaining points = max(0, effective capacity − confirmed points − active holds)

A cart must fit the remaining points. It must also fit the time left before pickup. Check cumulative work due through each affected deadline against available preparation time, including later commitments. Exclude elapsed time and count outstanding work only once in this check.

## Example at 12:40
The 12:50 slot has 20 base points. Six points from earlier orders are unfinished. The slot can now accept 14 points in total. With nine already booked and two held for payment, three remain. A five-point cart gets the next feasible deadline.

## When existing bookings exceed capacity
If 17 points were already confirmed, the shop is three points over its revised limit. Preserve all 17, stop new bookings for that slot and flag it for staff. Recompute estimates and notify affected customers. At each deadline, recalculate outstanding work from remaining items across all overdue orders. Never add a previous backlog snapshot again.

## Live kitchen controls
- Kitchen Behind initially reduces the next two slots by 40%. Staff can adjust the reduction, extend it to a third slot or clear it. Repeated taps must not stack reductions.
- Pause stops new bookings for that shop. Existing orders remain visible. A temporary increase requires an expiry time and an audit entry.
- Estimate readiness using outstanding work ahead plus the order’s own work, current throughput and planned preparation start. Update on status changes. Flag a missed deadline even if an earlier estimate was optimistic.

---
# Payments and refunds
> Students use a shared campus wallet. The proposed visitor checkout charges only the purchase amount through a test payment gateway.

## Student wallet
Online top-ups remain pending until a signed gateway webhook confirms payment. Cash top-ups require an authorized counter operator and student QR. Suggested trial limits are INR 2,000 balance and INR 1,000 daily deposits. Show the exact shortfall at checkout. Direct students to the counter during gateway outages.

Store amounts in integer paise. Keep an append-only ledger and a balance record updated together. A conditional balance debit, slot allocation, daily token increment, order and audit record commit in one transaction. Concurrent purchases cannot spend the same funds. Retried requests return the original outcome.

## Guest checkout
Reserve capacity for a proposed two minutes while payment is pending. Link the hold to the quoted cart and payment intent. A verified successful webhook converts a valid hold into a confirmed order once. Failure or timeout releases the hold. A late payment without a valid reservation triggers a tracked refund. Show payment status through a private recovery link.

## Cancellations and stock changes
- Customers cannot cancel confirmed orders. Staff can cancel Accepted or Preparing orders with a recorded reason. A closure also requires review of Ready orders that cannot be handed over.
- If an item sells out, block new purchases and identify unfulfillable quantities. Refund only those quantities at the original price. Keep the remaining items and token. Cancel fully if nothing remains. Release only unused preparation workload.
- Refund wallet purchases through a system reversal linked to the original debit. Refund guests to the original payment method. Track pending, completed and failed refunds, and prevent cumulative refunds above the amount paid.

## Reconciliation
Separate wallet deposits from sales. Attribute sales and reversals to the fulfilling shop. Reconcile counter cash, online credits, outstanding wallet balances and net shop sales daily. Refunds are distinct from deposits and must remain payable even at a deposit limit.

---
# Technical design
> One responsive React application serves customers and staff. A persistent Node.js service handles bookings, payments and live updates.

## Application stack
- Client uses TypeScript, React, Vite, Tailwind CSS, React Router, TanStack Query and Zustand. Recharts powers dashboards. Browser camera access over HTTPS supports pickup scans.
- Server uses Express, shared Zod validation, MongoDB Atlas transactions through Mongoose, Socket.IO, scheduled jobs and structured logs. Use Asia/Kolkata for business dates and store timestamps in UTC.
- Use Razorpay test mode or a clearly labelled simulator with the same payment and refund lifecycle. Keep credentials server-side. Deploy the client to static hosting and the server to a persistent host.

## Data and access boundaries
Every menu, slot, order, hold, capacity observation and staff action belongs to a shop. Verify membership on each staff request and socket subscription. Enforce unique tokens per shop and business date. Restrict student order access to its owner. Guest links use unpredictable, expiring credentials separate from pickup secrets.

Hash passwords and PINs. Lock PIN verification after three failed attempts, provide verified email recovery and rate-limit sensitive operations. Use secure HTTP-only session cookies and protect state-changing requests against forgery. Keep private credentials out of logs and public displays.

## Reliability
Use unique operation keys for checkout, credits, reversals and payment events. Reconcile expired holds, overdue orders and missed callbacks through retry-safe jobs. Publish updates after commit. On reconnect, fetch current server state before accepting new actions.

## Operational dashboards
Show booked versus effective capacity, pending holds, overdue preparation points, throughput trends, on-time rate, sales, top items and refund status. Campus administrators also see shop comparisons, counter handling time and funding sources.

---
# Validation and demo
> The demonstration should show whether customers wait less, how many get served and what happens when the kitchen falls behind.

## Compare three scheduling policies
Replay the same 100 arrivals across three shops under a conventional walk-in queue, fixed weighted slots and adaptive weighted slots. Use identical menus, customer preferences, service times, staffing disruptions and pickup counters. Repeat across several random seeds. Compare shop suggestions separately to isolate their effect.

## Measure the outcome
- Report median and 95th-percentile physical wait from arrival at the counter to handover. Record arrivals explicitly. If simulated, state when customers are assumed to arrive.
- Report checkout-to-ready time, percentage ready by the original deadline, completed orders, refusals, abandoned checkouts and peak crowd size. Include missed demand so that rejecting customers cannot appear to improve service.
- Compare estimated throughput against simulated sustainable capacity during busy periods. Pilot targets include status updates within two seconds, counter handling under 30 seconds and top-up waits under two minutes.

## Acceptance tests
Run a 40-customer simultaneous checkout burst. Require zero wallet overspends, duplicate charges, duplicate tokens or admissions beyond capacity at commit. Verify that reduced capacity protects prior bookings. Test cross-shop access denial, repeated QR scans, late payments, partial refunds, low demand and reconnect recovery.

## Five-minute walkthrough
1. Open the site as a visitor. Compare shops, then show one owner’s initial capacity and recent observations.
2. Place a student order and show a guest payment hold. Start the rush and demonstrate the next feasible pickup suggestion.
3. Slow one kitchen. Show carry-over, delay alerts and another shop continuing independently. Demonstrate an item refund.
4. Scan a ready order and show its token disappearing. Close with the policy comparison and clearly identify simulated results.

---
# Delivery and decisions
> The first milestone is a working order from browser to kitchen to verified pickup. Each later milestone adds a testable capability.

## Implementation sequence
1. Create campus and shop permissions, then build menu management, student registration, PIN verification and public browsing.
2. Complete one shop’s ordering path with a test wallet, weighted deadlines, atomic checkout, tokens, kitchen status changes, tracking, history and pickup.
3. Add independent shop onboarding, discovery, shop dashboards and campus reporting. Verify that staff cannot operate another shop’s queue.
4. Add adaptive estimation, backlog recovery, live controls and delay notices. Replay known workloads before enabling automatic changes.
5. Complete visitor checkout, counter deposits, online top-ups, reversals, walk-ins and closure handling. Run the concurrency tests and comparative demonstration.

## Decisions adopted for this proposal
- Each checkout belongs to one shop. The campus wallet is shared. Guest payment is a separate test-mode path. There is no waitlist.
- A shop’s estimate changes only with credible busy-period evidence. Existing orders survive reductions. A grace period protects customers when food is ready before their booked time.
- The first version uses one workload estimate per shop. Parallel stations and batch cooking can make this inaccurate. Station-specific scheduling is a future extension if measurements show persistent bottlenecks.

## Before campus deployment
Pilot with staff to validate preparation weights, status accuracy, guest recovery, accessibility and physical pickup congestion. Obtain campus approval for wallet custody, shop settlement and refund procedures before accepting real money. Review privacy and retention rules for guest data.

> Outside the hackathon scope   /   Live financial settlement, native apps, multiple campuses, demand forecasting with machine learning and automated station scheduling.
