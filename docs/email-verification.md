# Real inbox verification

The local inbox app verifies a student's email before registration or credential recovery. It accepts any valid recipient email with Gmail or a verified Resend domain. The Resend test sender is restricted to one account inbox. Staging and live registration still require an exact match with COLLEGE_DOMAIN.

## Single-inbox test with Resend

For local testing before domain verification, set `LOCAL_EMAIL_PROVIDER=resend`, `RESEND_FROM=onboarding@resend.dev`, `RESEND_TEST_RECIPIENT` to your Resend account email and `RESEND_API_KEY` to a private sending key. Use that same account email in both forms. This option works only in `npm run preview-verified`. Other recipients are rejected before a challenge is created. QLess never redirects another user's code to the test inbox.

To test additional recipients, verify a sending domain, change RESEND_FROM to a sender on that domain, clear RESEND_TEST_RECIPIENT and restart. The regular server rejects the test domain. See [Resend's testing restriction](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain) retrieved through Context7.

## Run locally

Use a separate terminal in the QLess project. Set only the chosen provider's values in the root `.env` file. Keep this file private. If any credential has appeared in chat, a screenshot or Git, revoke it and generate a replacement before testing.

| Setting | Gmail for a small test | Resend for a verified domain |
| --- | --- | --- |
| LOCAL_EMAIL_PROVIDER | `gmail` | `resend` (default) |
| Sender | GMAIL_USER is the sending Gmail account | RESEND_FROM is a sender address on your verified domain |
| Secret | GMAIL_APP_PASSWORD is a fresh 16-character Google app password | RESEND_API_KEY is a sending key for that domain |
| Setup | Enable two-step verification and create an [app password](https://myaccount.google.com/apppasswords) if available. Install the locked dependencies with `npm install` if Nodemailer is missing. | Verify the [sending domain](https://resend.com/domains) and create a [sending key](https://resend.com/api-keys). A public Gmail address cannot serve as your Resend domain. |

Keep DEMO_MODE and ALLOW_ROLE_REGISTRATION false or unset. Leave QLESS_ENV unset or set it to development. From the repository root run the following command.

```sh
npm run preview-verified
```

Visit [QLess sign-in](http://127.0.0.1:4100/signin) after the server starts. Restart after configuration changes. The existing demo on localhost port 5173 remains simulated. Neither changing an API key nor editing the demo flags converts a running demo into the verified app.

## Optional sample shops

Start the local verified preview, then run `npm run import:shops` from another terminal in the project root. Refresh Explore shops. The five outlets and 20 menu entries persist across restarts. The Coffee Corner lists Mango Smoothie as unavailable to exercise the sold-out state.

The [importer](../server/src/import-shops.ts) only connects to the loopback database on port 27019. It checks the database name, the resolved data directory and the existing development marker. It refuses demo and hosted environments. All inserts run in one transaction. Existing sample outlets are skipped, including their menu edits. Conflicts with a real shop code or a pending owner invitation abort the import.

The [shared catalog builder](../server/src/sample-catalog.ts) supplies the same hours, capacities, prices and availability as the demo. The verified import assigns non-login owner references and empty kitchen teams. It creates no users, credentials, funds or staff permissions. You can browse, request quotes and test checkout. Kitchen actions require authorized staff. Use the isolated demo for multi-role testing.

[Catalog tests](../server/test/catalog.test.ts) cover database restrictions, conflict rollback, repeat imports and preservation of existing accounts. Context7 supplied [MongoDB transaction handling](https://github.com/mongodb/node-mongodb-native/blob/main/src/sessions.ts) and [Node.js path resolution](https://github.com/nodejs/node/blob/v24.22.2/doc/api/fs.md). Context7 served current driver sources for MongoDB driver 7.9.1.

## What changed

- [Local launcher](../server/src/verified.ts) builds on the root npm script, uses a dedicated MongoDB replica set on port 27019 and stores accounts in `.qless-verified-db`. Only loopback is used. The signing secret changes on restart, so sign in again and request fresh codes. No demo accounts or shops are seeded. Payments remain simulated.
- [Email delivery](../server/src/email.ts) builds text and HTML with the code in the body only. Gmail checks SMTP authentication on startup and recipient acceptance on send. Resend validates the sender format locally and checks for a successful response with a message ID on send. Credentials, recipient and message bodies stay out of error logs. No fallback to a preview or another provider occurs on rejection.
- [Identity](../server/src/identity.ts) stores a signed digest with zero attempts until delivery is accepted. Activation checks the same contact, purpose, digest and issue time. A stale response cannot activate a newer challenge. Five attempts, ten-minute expiration, a 30-second resend cooldown and atomic one-time consumption apply. Provider acceptance does not prove arrival or ownership. Only entering the correct code verifies the address.
- [Startup](../server/src/main.ts) rejects open enrollment outside local development. Normal staging and live startup accept an HTTPS relay or Resend. The relay takes precedence. The local Gmail option is unavailable in production.
- [API health](../server/src/app.ts) exposes a localEmail flag. [Sign-in](../client/src/main.tsx) uses it to show email-only enrollment and recovery without staff registration, mobile options or demo previews. No sender key reaches the UI.
- Git and Docker ignore local account data and private environment files. Keep this server local, with no tunnel or public proxy.

## Manual verification

1. Select Register Account, enter a real inbox you control, a unique test register number, password and four-digit PIN. Request a code. The browser must never display the code.
2. Check the inbox and spam folder. Submit a wrong code once, then the emailed code. Confirm that a new account opens. The shop list starts empty unless you imported the optional sample shops.
3. Sign out. Use Forgot password or PIN and request a new code. The registration code must fail for recovery. Reset the credentials and sign in with the new password.
4. If a request is rejected, confirm the selected provider, sender and credential. Gmail needs SMTP access. For Resend, check the sending domain, API key permissions and delivery events. A 503 means the code was not activated. Wait 30 seconds before retrying.

## Evidence and references

The server type check and client build passed. The [foundation tests](../server/test/foundation.test.ts), scheduler tests and Rush Lab tests passed 25 cases using mocked providers where required. The user subsequently confirmed local Resend inbox verification. The [release checklist](phase-1-release.md) records current database-backed results.

Context7 references used for this change include [Resend email submission](https://resend.com/docs/ai-onboarding), [Nodemailer transport verification](https://github.com/nodemailer/nodemailer), and [MongoDB Memory Server replica-set options](https://github.com/typegoose/mongodb-memory-server/blob/v12.0.0/README.md). See also [Gmail setup](https://nodemailer.com/guides/using-gmail) and [Resend sender domains](https://resend.com/docs/dashboard/domains/introduction).
