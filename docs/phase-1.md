# Phase 1 · Accounts and deployment isolation

**20 December 2026 · Implemented and tested · Release approval pending**

See the [Phase 1 release checklist](phase-1-release.md) for the latest tests, MFA migration and remaining release decisions. [Data controls and recovery](data-controls.md) covers retention and restoration. [Real inbox verification](email-verification.md) covers Resend and Gmail.

Based on proposal pages 2–3 and repository baseline `f947feb`. The local Resend test was confirmed by the user. A paid pilot still requires a passing release workflow, campus sign-off and the later payment and operations phases.

## Changes and acceptance checks

| Proposal item | Change | Check |
| --- | --- | --- |
| 1.1 · Build | [Workflow](../.github/workflows/gate.yml) runs a locked install on Node 24 for pull requests and pushes to main. It checks Chrome and Nodemailer, runs `npm run gate` and preserves the log and available screenshots for seven days. | Confirm a clean run in GitHub Actions. Require the `gate` check in the repository rules before release. The workflow alone does not enforce merge protection. |
| 1.1 · Mail adapter | [Identity](../server/src/identity.ts) loads Nodemailer only when sending via Gmail. Demo, relay and Resend can start independently of SMTP. The lockfile still requires Nodemailer. | Check a clean install and send to a controlled inbox. A missing SMTP module must fail delivery without revealing the code. |
| 1.2 · Verification | [Identity](../server/src/identity.ts) removes the SVG CAPTCHA endpoint and rejects its fields. Both forms require a six-digit code scoped to one contact and purpose. A matching unexpired challenge is deleted atomically. | Reusing a code, changing the recipient or changing the purpose must fail. Two simultaneous valid resets should produce one 204 and one 403. |
| 1.2 · Delivery | Demo mode skips providers. Outside demo, a configured HTTPS relay takes priority over Gmail and Resend. A challenge becomes usable only after the provider accepts it. SMS relays require HTTPS and reject redirects. | Mocked relay success returns no code. Failure returns 503. A recovery request for an unknown contact skips sending and returns a generic receipt. |
| 1.2 · Forms | [Sign-in](../client/src/main.tsx) adds code entry, mobile autofill, a resend countdown and a demo inbox. Changing the contact or form clears the code. [Messages](../client/src/common.tsx) explain wrong codes, delivery failures and domain restrictions. | At mobile width, request a code, edit the contact and check that the old preview disappears. Complete sign-up and recovery separately. |
| 1.3 · Access | Outside demo, public registration is student-only. Hosted registration requires the exact configured college email domain. Phone sign-up and public role selection remain demo-only. No secondary contact is accepted. | Test the configured domain, a subdomain, an unrelated address, both contacts together and all four staff roles. |
| 1.3 · Sessions | Registration now creates a session record. [Authentication](../server/src/auth.ts) rejects a session ID that is missing from storage, revoked or owned by another user. Reset increments the account version, marks session records revoked, disconnects sockets and clears the cookie. | Verify an old cookie fails and the new password works. Existing phone accounts must use SMS recovery because their email may be synthetic. Review any legacy dual-contact accounts before migration. |
| 1.4 · Environments | [Startup](../server/src/main.ts) checks [deployment settings and database ownership](../server/src/environment.ts). [Database](../server/src/db.ts) adds a deployment marker. [Demo](../server/src/demo.ts) and [seed](../server/src/seed.ts) use separate demo configuration. [Render](../render.yaml) explicitly selects demo. | Use disposable databases to check that switching a demo or staging database to live fails before serving requests. |
| 1.5 · Logs | [Structured logs](../server/src/infra.ts) redact nested code, previewCode, currentOtp and mfaCode fields. Seed output no longer prints a password or PIN. | Inspect a redacted event. Avoid logging request bodies and provider secrets. |
| 1.5 · Privacy and recovery | [Data controls](data-controls.md) adds deletion reviews, session and enrollment cleanup, restricted campus order views, contact redaction and a disposable database recovery exercise. | Run `npm run test:restore`. Verify request submission and withdrawal, then use a separate campus administrator to review a second request. |

## API migration

Replace calls to `GET /api/auth/captcha` with `POST /api/auth/challenge`. Do not send `captchaId` or `captchaCode`. Submit exactly one contact and, if specified, its matching channel.

```json
{"purpose":"register","channel":"email","email":"student@college.example"}
```

Replace the example domain with the configured domain. The response contains `deliveredTo`, `channel` and `sent`. Only demo responses include `simulated` and `previewCode`. A recovery receipt does not confirm that the account exists. Codes expire after ten minutes, allow five incorrect attempts and have a 30-second resend cooldown while the record exists.

| Endpoint | Required fields | Success |
| --- | --- | --- |
| `POST /api/auth/register` | College email, registerNo, password, four-digit pin and six-digit code as strings | 201 with profile and session cookie |
| `POST /api/auth/recover` | Same contact as the recovery challenge, new password, new pin and code | 204 with cleared cookie |

Use `purpose: "recover"` for recovery. If the code is consumed and a later account check fails, request a fresh code. Roll out the UI and API together. Old CAPTCHA clients will receive an input error.

## Deployment settings

Start from [.env.example](../.env.example). Keep secrets out of Git. Use distinct origins, database credentials and signing keys for each environment.

| Mode | Settings and behavior |
| --- | --- |
| Local demo | `npm run preview-demo` uses `.qless-db` and a private local signing key by default. Override with `DEMO_MONGODB_URI` and `DEMO_JWT_SECRET`. The standalone seed command requires a dedicated empty demo URI. Local HTTP binds to loopback unless HOST is set. |
| Hosted demo | The Render blueprint sets `QLESS_ENV=demo` and `DEMO_MODE=true`. Give this service its own MONGODB_URI and JWT_SECRET. Anyone with access can use the demo role buttons and read demo codes. |
| Development | `QLESS_ENV=development`, demo and role registration disabled. Payment simulation does not enable code previews. Configure a test inbox and delivery provider. Only the verified local launcher permits open email enrollment. |
| Staging or live | Set `NODE_ENV=production`, `QLESS_ENV=staging` or `live`, and set DEMO_MODE, SIMULATED_GATEWAY and ALLOW_ROLE_REGISTRATION to false. Set the approved COLLEGE_DOMAIN, HTTPS origin, Resend credentials or HTTPS relay credentials, MONGODB_URI, a unique JWT_SECRET of at least 32 characters and a separate MFA_ENCRYPTION_KEY as 64 random hex characters. Use a separate test domain in staging. |

### Database migration

On first startup an empty database receives an environment record in the `deployment` collection. A conflicting environment stops startup. A legacy seed ledger entry with actor `simulator` and reference `Demo balance` is accepted only in demo mode. Other unmarked databases with QLess data require review.

Back up existing data before rollout. For an unmarked database, verify its origin and accounts on a restored copy. Use a fresh isolated database for new pilots. Do not remove markers to make a deployment start. To roll back, stop traffic and restore the previous compatible application and database snapshot in isolation. Keep public registration and recovery disabled on any build that still accepts CAPTCHA as account proof.

## Verification record

The [release checklist](phase-1-release.md) supersedes earlier test counts. The clean install passed. The latest run passed 77 tests across ten suites, including the sample catalog import. Frontend and server checks, separate hosted-mode startups and a temporary database restore also passed. GitHub Actions passed the browser journeys, responsive checks and offline demo on Linux. Local macOS Chrome remained blocked. See [staff access](staff-access.md) and [the migration procedure](phase-1-release.md#existing-hosted-accounts) before enabling hosted access.

## Context7 references

These sources informed the implementation. Policy choices such as the college domain, cooldown and pilot scope come from QLess.

| Topic | Documentation retrieved through Context7 |
| --- | --- |
| Locked installs and CI | [npm ci](https://github.com/npm/cli/blob/v11.21.1/docs/lib/content/commands/npm-ci.md) and [GitHub Actions artifacts](https://docs.github.com/en/actions/tutorials/store-and-share-data) |
| Mail adapter | [Node.js createRequire](https://github.com/nodejs/node/blob/v24.22.2/doc/api/module.md) and [Nodemailer transport](https://github.com/nodemailer/nodemailer) |
| Single-use codes | [MongoDB Node driver Collection.findOneAndDelete](https://github.com/mongodb/node-mongodb-native/blob/main/docs/7.10/classes/Collection.html) |
| Form reset | [React preserving and resetting state](https://github.com/reactjs/react.dev/blob/main/src/content/learn/preserving-and-resetting-state.md) |
| Handler tests | [Vitest module spies](https://github.com/vitest-dev/vitest/blob/v4.1.12/docs/guide/mocking/modules.md) |

Context7 returned npm 11.21.1 for 11.20.0, MongoDB driver 7.10 documentation for 7.9.1 and current React documentation for 18.3.1. No dependency versions were changed.
