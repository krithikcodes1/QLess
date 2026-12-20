# Phase 1.5 · Data controls and recovery

**20 December 2026 · Local verification**

The pilot now accepts account deletion requests in **Profile → Security & authenticator → Account deletion**. Campus administrators review them in **Campus overview → Account deletion requests**. Closing a review records the response. It does not deactivate an account, erase data or write off money.

## Retention and access

These are the current application rules. The campus must still approve retention periods for durable records, logs, external providers and backups before a paid pilot. No automatic purge is scheduled for those records.

| Records | Access and purpose | Current lifetime |
| --- | --- | --- |
| Email, optional phone and registration number, account QR, role, password and PIN hashes, enabled authenticator secret | The user sees their profile. The campus admin directory shows active accounts, role, email and registration number. Shop owners see staff emails. Hashes and enabled MFA secrets stay on the server. | Retained until reviewed removal. Deactivating a user preserves their record. |
| Sign-up and recovery challenges | Server uses the contact, purpose, verification hash, attempts and timestamps. The delivery provider receives the destination and message. | A successful check consumes the challenge. Valid for up to 10 minutes. An expiry index clears old rows asynchronously. |
| Staff invitations and pending MFA | Invitation recipient and authorized sender workflows. Pending authenticator setup is private to the account. | Invitations expire after 48 hours. Pending enrollment expires after 10 minutes. Expired setup secrets are cleared during hourly maintenance. |
| Login session, IP, device and activity times | Account holder can inspect and revoke sessions. | Session lifetime is eight hours. Expired rows disappear from the session list and are removed during hourly maintenance, including previously revoked sessions. |
| Orders, shop, token, lines, timing, customer ID, status history, refunds | Customers see their receipts. Assigned shop staff handle active orders. Campus admins see orders for their campus shops. Keep guest tracking links private. | Retained for order history, disputes and reconciliation. Pickup expiry ends collection eligibility and leaves the order on file. |
| Wallet ledger, payment intents and events, idempotency receipts, counters, audit trail | Account holders see their wallet history. Counters handle deposits. Authorized staff and administrators use scoped reports and reconciliation. | Retained. Review linked IDs, receipt results and free text during deletion. Never silently remove ledger entries or change balances. |
| Support category, subject, description, optional token, response, user and campus IDs | Requester and campus admin. No new copy of the email is stored. Old copies are excluded from ticket responses. | Open and resolved tickets persist. Legacy emails remain in storage until separately reviewed. |
| Deletion requests, review outcome and transition audit | Signed-in requester sees the latest request. Other administrators on that campus see the oldest 50 outstanding requests. Audit holds the actor, time, status and request reference. | Retained for review history. Keep responses free of contact details, credentials and unnecessary personal information. |
| Operational logs and public boards | Operators get structured events. Anyone viewing a board sees the shop name and unexpired ready tokens. | Log storage lifetime depends on the hosting provider. A token leaves the board when collected or expired. |

Database operators and anyone with backup access can read more than the application exposes. Limit access to named operators, log recovery access and keep credentials out of version control. Existing copies in historical logs, tickets, audit rows or backups have not been rewritten.

## Request handling

1. Sign in with a registered account and confirm the current password. An enrolled account also needs a fresh authenticator code. The seeded demo role buttons use randomized passwords. For a local test, register a synthetic demo account first.
2. QLess derives the user and campus from the authenticated session. It accepts one outstanding request per account. The requester can withdraw a pending request. Once review starts, contact campus support for a change.
3. A different campus administrator on the same campus starts review. Check the account ID, active orders, wallet balance, pending payments, disputes, refunds, tickets, shop ownership and staff responsibilities. Resolve or transfer outstanding obligations before removal. Never ask for a PIN, password, OTP or QR in a ticket.
4. An authorized operator carries out approved removal separately. Record the decision and applicable retention grounds. Revoke access, transfer ownership, remove unnecessary contact and authentication data, review free-text copies and preserve required financial references. Keep a protected record of removals to reapply after recovery. Arrange a response through an approved channel before disabling sign-in.
5. Record what was actually removed or retained, the reason, and any next steps. A user with access can read the latest response in Security. Do not claim erasure based on a closed request. Accounts with only one eligible administrator need another authorized reviewer.

### API and implementation

| Route under `/api` | Behavior |
| --- | --- |
| `GET /privacy/deletions` | Latest own request or JSON null |
| `POST /privacy/deletions` | Password and optional mfaCode. Returns 201, or 409 on duplicate outstanding requests. Eight requests per minute per IP. |
| `DELETE /privacy/deletions/:id` | Withdraw own pending request with a JSON body of `{}`. Returns 204. |
| `GET /admin/privacy/deletions` | Campus admin queue excluding the reviewer's own requests |
| `PATCH /admin/privacy/deletions/:id` | Move pending to reviewing, then reviewing to closed with a 10–500 character outcome. Stale, self-review and cross-campus transitions return 404. |

- [Privacy routes](../server/src/privacy.ts) commit state and audit changes together. [Database indexes](../server/src/db.ts) prevent duplicate active requests and support expiry scans. [Security and admin controls](../client/src/Privacy.tsx) refresh every 30 seconds. [The privacy notice](../client/src/ReadinessPages.tsx) explains what persists.
- [Authentication](../server/src/auth.ts) shares one eight-hour duration with the [session list](../server/src/readiness.ts) and [maintenance worker](../server/src/main.ts). Cleanup starts on the first successful background tick, then runs roughly hourly. Offline time delays cleanup. Expiry checks stay independent of cleanup.
- [Campus views](../server/src/readiness.ts) derive order scope from shop membership because orders do not have a campus field. Public campus listings omit owners and kitchen rosters. New offboarding audit entries store the target ID without email.
- [Logs](../server/src/infra.ts) redact named sensitive fields in nested objects and arrays. [The API](../server/src/app.ts) omits untrusted error text and projects only tokens from the board query. Key-based redaction cannot detect every value hidden in arbitrary text. Log fixed event names, counts and allowlisted metadata. Never log request bodies, headers or provider responses.

## Recovery exercise

Run `npm run test:restore` from the project root with locked dependencies installed and a compatible MongoDB binary available. The [test](../server/test/restore.test.ts) uses a private temporary directory and a local [single-node replica](../server/test/replica.ts). It accepts no database URI or recovery target. It is also part of `npm run check`.

1. Create synthetic demo accounts, shops, menu items, a purchase, a wallet debit, a support ticket and an outstanding deletion request.
2. Capture every application collection and the user indexes, disconnect and stop the replica. Copy the stopped data directory to a backup, remove the test source and restore from the copy into a different empty directory.
3. Open the restored replica without running application setup. Compare all records and user indexes, verify that demo data fails the live environment check, reconcile the wallet with the ledger and commit a ticket update in a transaction.
4. Stop the temporary replica and discard the exercise directory. The test contains no real accounts, sends no email and produces no retained backup.

### Before live traffic

- Agree with the campus on the maximum acceptable data loss and downtime, the recovery owner and backup expiry. Configure protected, encrypted backups with separate access controls and failure alerts. A stopped local copy does not exercise hosted snapshots or point-in-time recovery.
- Restore an actual provider backup in a restricted recovery environment under the same data controls as its source. Keep traffic, payment callbacks, mail, SMS and scheduled jobs disabled. Never load customer records into demo or staging.
- Verify environment ownership, indexes, record counts, recent order and refund totals, payment events, ledger balances and the last successful write. Reconcile events after the recovery point with the payment provider. Reapply removals and revoked access, invalidate sessions, challenges, invitations and pending enrollments, and check expired pickups before reopening.
- Record the source snapshot, recovery time, discrepancies and operator sign-off. If a check fails, keep the recovered instance isolated and preserve the previous database for investigation. Do not overwrite the source or change its environment marker.

## Verification record at Phase 1.5

See the [release checklist](phase-1-release.md) for later tests and hosted authenticator encryption.

- Type checks, all **69 tests in eight suites**, the web build and the isolated restore passed. [Privacy tests](../server/test/privacy.test.ts) cover duplicate submissions, authentication, MFA reuse, self-review, withdrawal, campus isolation, cleanup and log redaction. [Readiness tests](../server/test/gaps.test.ts) cover support email minimization. [API tests](../server/test/api.test.ts) assert the exact public board response.
- Test replicas use loopback TCP without a shared Unix socket. The gate uses Node's tsx import hook to avoid a separate CLI socket. The [browser journey](../client/tests/flows.mjs) includes request and withdrawal. Chrome exited during launch in this workspace, so the automated browser, responsive and offline steps remain unverified.
- A separate in-app browser check on an isolated fixture confirmed submission, withdrawal, resubmission, admin review, recording an outcome and an empty queue afterward. No deployed service or production backup was tested.

## Documentation sources

Context7 supplied [MongoDB session handling](https://github.com/mongodb/node-mongodb-native/blob/main/src/sessions.ts), [filesystem backup and recovery](https://github.com/mongodb/docs/blob/main/content/manual/manual/source/tutorial/backup-with-filesystem-snapshots.txt), [MongoDB Memory Server 12.0.0](https://github.com/typegoose/mongodb-memory-server/blob/v12.0.0/README.md) and [Node filesystem operations](https://github.com/nodejs/node/blob/v24.22.2/doc/api/fs.md). It returned current MongoDB sources for driver 7.9.1 and server 8.3.16. The [MongoDB backup guide](https://www.mongodb.com/docs/manual/core/backups/) covers the write-stop requirement for filesystem copies. Retention choices and review steps are QLess engineering decisions.
