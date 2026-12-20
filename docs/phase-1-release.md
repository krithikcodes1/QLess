# QLess Phase 1 release checklist

**20 December 2026 · Implementation complete locally · Release approval pending**

The build, API and storage checks below ran on temporary databases with synthetic accounts. No project database was migrated, no provider was contacted during the release tests and no deployment was made.

## Evidence

| Proposal item | Result | Evidence |
| --- | --- | --- |
| 1.1 Clean install and build | Passed | An isolated directory with the locked manifests and current sources ran `npm ci` with Node 26.12.1 and npm 11.20.0. Nodemailer and bcrypt loaded. Server and client types, Vite and offline HTML generation passed. |
| 1.1 Automated browser gate | Blocked locally | The clean install passed 76 tests in nine suites. A later local run including the catalog import passed 77 tests in ten suites and the production build. Desktop Chrome exited at launch. A separate Chromium headless shell attempt failed at macOS process registration. The automated user journeys, viewport assertions and offline browser checks still need a successful run. |
| 1.2 Contact ownership | Passed with a test relay | Registration and recovery accept delivered, purpose-bound codes. Recovery revokes both prior sessions in the [release tests](../server/test/release.test.ts). The local Resend inbox was verified separately by the user. |
| 1.3 Privilege and sessions | Passed | [Access](../server/test/access.test.ts), [API](../server/test/api.test.ts) and release tests cover invitations, tenant boundaries, MFA, replay, removal and logout. [Migration](../server/src/migrate-mfa.ts) preserved the authenticator on a synthetic account and a second pass changed zero accounts. |
| 1.4 Environment separation | Passed in isolated processes | Separate staging and live launches served the sign-in page, shop list and health endpoint with demo login unavailable and simulation disabled. Staging rejected accounts outside the configured domain and refused reclassification as live. |
| 1.5 Data controls | Passed locally | [Data controls](data-controls.md) includes the access inventory, request workflow and successful stopped-replica restore. Hosted recovery evidence and retention approval still belong to the operator. |

## Release gate

1. Use a clean checkout with Node 24, Chrome and an available MongoDB test binary. Run `npm ci` and `npm run gate`. The gate runs type checks, tests, the production build, browser journeys and offline checks. Any failure stops the run.
2. The [workflow](../.github/workflows/gate.yml) runs for pull requests and pushes to main. It propagates a failed command through the log pipeline. It retains the gate log and available screenshots for seven days. The repository maintainer must require **gate** in the main branch rules and confirm a green run for the exact revision before release. No remote rules were changed.
3. For a separate local diagnostic on a supported host, use `npx playwright install --only-shell chromium` and `QLESS_BROWSER=chromium npm run gate`. The [role journeys](../client/tests/flows.mjs), [viewport checks](../client/tests/visual.mjs) and [offline checks](../client/tests/offline.mjs) share that selection. The default CI run still uses Chrome.

## Hosted configuration and MFA

- Set NODE_ENV to production and explicitly select QLESS_ENV of staging or live. Give each its own MongoDB replica set, HTTPS origin, college domain, email credentials, JWT_SECRET and MFA_ENCRYPTION_KEY. Keep demo, public staff registration and payment simulation disabled. The checked-in Render service is for demo use only.
- Generate each MFA_ENCRYPTION_KEY from 32 independent random bytes encoded as 64 hexadecimal characters. Store it in the hosting secret manager and keep a protected recovery copy separate from database backups. A replacement value cannot decrypt existing factors. Never paste keys into a ticket, Git or a chat.
- [Authenticator storage](../server/src/mfa-storage.ts) uses AES-256-GCM, a new 12-byte nonce per setup, a 16-byte authentication tag and the account and campus as authenticated data. The server checks the stored factors before listening. Local development and demo still use unencrypted test enrollment records. Use only test authenticators there.
- [Startup](../server/src/main.ts) verifies the environment marker before [index creation](../server/src/db.ts). [Deployment checks](../server/src/environment.ts) validate the domain. Staging accepts accounts at its dedicated test domain and rejects phone accounts. The [sign-in form](../client/src/main.tsx) and [challenge handler](../server/src/identity.ts) restrict staging registration and recovery to that domain. Operators must confirm that identities, balances and imports are synthetic. The app cannot establish the origin of arbitrary imported data.
- [Session checks](../server/src/auth.ts) reject cookies without a stored session ID outside demo. [Logout](../server/src/app.ts) revokes all session rows and changes the account version in one transaction. [The payment adapter](../server/src/paymentAdapter.ts) returns GATEWAY_DISABLED when simulation is off and no provider is configured. Phase 1 does not authorize accepting real payments.

### Existing hosted accounts

For a new empty hosted database, no MFA conversion is needed. For existing accounts, rehearse on an isolated recovery copy first.

1. Confirm the deployment marker, restore a verified backup and stop application writers. Configure the matching secrets through the operator environment. Keep payment, mail and SMS delivery disabled on the recovery copy.
2. Run `npm run migrate:mfa` for read-only preflight. Review the count. A missing or mismatched marker, unreadable encrypted seed or unsupported legacy factor stops conversion. Do not edit the environment marker to force a match.
3. After operator approval, run `npm run migrate:mfa -- --apply` in the offline target. Each transaction encrypts an older supported TOTP seed where needed, cancels pending enrollment, revokes sessions, increments account version and records an audit reference. Existing encrypted enrollments remain intact. Partial runs can be repeated with the same key.
4. Repeat preflight and expect zero changes. Restart with the same key. Verify first login with a fresh code and rejection of prior sessions. If verification fails, keep traffic stopped, recover the original secret and use the verified backup with a compatible application version. Reapply any subsequent revocations before reopening.

### Lost devices and pre-TOTP accounts

The migration cannot verify ownership of a lost device or convert the former custom MFA prototype. Keep the account blocked. A campus administrator should verify the person through an independent institutional channel, record the request and have a second authorized operator review privileged accounts. Revoke sessions and invitations, remove privileged roles and transfer shop duties before any re-enrollment. Never request an OTP, setup QR or password through support.

For an unsupported legacy factor, an authorized operator must handle the quarantined account offline under the approved recovery process. Restore access only after fresh contact verification and authenticator enrollment. Reissue required staff invitations and record reviewer IDs and timestamps. No public reset bypass exists. A password reset alone preserves the enabled factor.

## Campus and hosting decisions still required

| Owner | Required evidence |
| --- | --- |
| Repository maintainer | Green gate on the proposed release revision and a required check on main |
| Hosting operator | Separate secrets and databases, verified sending domain, synthetic staging inventory, protected backup schedule and isolated hosted restore result |
| Campus administrator | Approved email domain, retention schedule, deletion reviewer and lost-device procedure |
| Canteen partner | Merchant account owner, refund owner, approved menu, service hours and people allowed to pause orders |
| Pilot coordinator | Anonymous baseline measurements before queue changes and provider onboarding status |

For the baseline, record the outlet, observation window, arrival time, payment completion time and collection time using an anonymous sequence number. Leave out names, contact details and order identifiers. No partnership, provider onboarding or campus approval is assumed.

## Documentation consulted

Context7 supplied [npm ci](https://github.com/npm/cli/blob/v11.21.1/docs/lib/content/commands/npm-ci.md), [Playwright browser setup](https://github.com/microsoft/playwright/blob/main/docs/src/browsers.md), [Playwright CI](https://github.com/microsoft/playwright/blob/main/docs/src/ci.md) and [Node.js authenticated encryption](https://github.com/nodejs/node/blob/v24.22.2/doc/api/crypto.md). It served npm 11.21.1 for 11.20.0, Node 24.22.2 for the target 24 line and current Playwright sources for 1.66.1. See also the OWASP guidance on [storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html) and [factor recovery](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html).

## Browser coverage update

The first GitHub run reached the guest, kitchen and counter checks, then looked for a shop selector from the retired landing page. The browser test now opens the current welcome page, checks the kitchen count and sample pickup status, and follows **Continue as guest** into the shop list. The separate rush simulation and offline checks remain in the workflow. Registration examples use synthetic identifiers.

A fresh runner also exposed a download lock conflict when several tests started MongoDB at once. The workflow now resolves the test binary once before starting parallel workers. This keeps isolated databases and all test cases. Context7 reference for the installed major version is [MongoBinary.getPath](https://github.com/typegoose/mongodb-memory-server/blob/v12.0.0/docs/api/classes/mongo-binary.md).

The welcome headline uses two or three lines depending on the available width. The visual check verifies the full heading, line count, heading width and page width at six viewport sizes. The welcome navigation and pickup preview rows can wrap on small phones.
