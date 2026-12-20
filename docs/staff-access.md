# Phase 1.3 · Staff invitations and administrator MFA

**20 December 2026** · Database tests and the GitHub browser workflow passed. Use the steps below to check individual invitations and device setup manually.

## Try the changes

Restart the relevant server after updating. The verified app serves a built client, so refresh alone can leave it communicating with the previous API. Use test accounts for enrollment. Losing the authenticator currently requires administrator-assisted recovery.

### Staff access in the demo

1. Run `npm run preview-demo`. Open [sign-in](http://localhost:5173/signin) in two separate browser profiles. Use the owner shortcut in one. In the other, register a new student with a fictitious email, password, register number, PIN and the demo inbox code. The seeded role buttons are for the isolated demo only.
2. In the owner's **Reports → Kitchen team**, invite the student's registered email. The student should have no queue access yet. The owner can see and cancel the pending invitation in **Profile**.
3. In the student's **Profile**, accept the invitation. Open the shop from the profile. Verify queue access, then check that the other shops and the owner's settings are unavailable for management.
4. Remove the member in **Kitchen team**. The old session should no longer work. Sign in again and confirm that the shop has disappeared from the student's profile.
5. For an admin invitation, sign in as the demo administrator, open **User permissions**, choose a registered test account and invite it as admin. The recipient must set up an authenticator before accepting. For a counter invitation, choose counter. Both require another sign-in after acceptance.

### Authenticator with real email

1. Restart `npm run preview-verified` and open [Profile](http://127.0.0.1:4100/profile). Use your verified login. The database is separate from the demo. A Resend test sender supports one recipient, so use the demo for multi-user checks.
2. Open **Security & authenticator**. Confirm your password and scan the QR in an authenticator app. If needed, expand the manual setup key. Keep both private. The enrollment expires in ten minutes.
3. Enter a code from the app. Confirm that the profile reloads and Security shows enrollment. Sign out. Try the password alone, an incorrect code, then a new authenticator code. A code used for enrollment or login cannot be reused in the same time step.
4. Password and PIN recovery does not remove MFA. Existing administrators without an authenticator receive an enrollment prompt after password verification. Access starts only after confirmation. The verified launcher never creates a first administrator or promotes the first registered account automatically.

## Permissions and API changes

The app uses in-app invitations for registered accounts on the same campus. No invitation email or public redemption link is sent. The default lifetime is 48 hours. The sender and recipient see pending invitations in Profile. The list refreshes every 15 seconds while the profile is open.

| Action | Who can perform it | Result |
| --- | --- | --- |
| POST /api/shops/:shopId/staff | Shop owner or campus admin | Invites a kitchen member to that shop. A 201 response contains invitationId and expires. |
| POST /api/shops | Campus admin | Stages the shop in an owner invitation. The shop is created on acceptance. Codes must still be unique then. |
| POST /api/admin/requests/:id | Campus admin | Rejects the application or sends an invitation. An accepted application creates a paused shop. |
| PATCH /api/admin/people/:id | Campus admin, excluding self | Invites a student to the counter or admin role. A change back to student immediately removes the campus role. |
| GET /api/invitations | Signed-in account | Lists its incoming and outgoing unexpired invitations. Shop drafts stay on the server. |
| POST /api/invitations/:id | Recipient or sender | Recipient submits action accept or decline. Only the sender can cancel. The signIn response flag means a new login is required. |
| DELETE /api/shops/:shopId/staff/:member | Shop owner or campus admin | Removes an actual kitchen member, invalidates their sessions and disconnects active sockets. Ownership is separate. |

Campus roles and shop memberships are separate. A counter operates campus deposits. Kitchen access is limited to assigned shops. Owners manage their own team and reports. Campus administrators can manage shops within their tenant. Existing shop membership is not automatically removed by a change to a campus role. Review both when offboarding someone. Account deactivation disables access and cancels outstanding invitations involving the account.

## Implementation record

- [Invitation handlers](../server/src/invitations.ts) and [database definitions](../server/src/db.ts) store a recipient ID, email, sender, tenant, role, scope and expiry. A unique index limits duplicate pending invitations per recipient and scope. The API checks expiry directly even before TTL cleanup. Consumption, role or shop changes, and audit writes share a transaction. Failed acceptance rolls back the consumption. The sender's authority is rechecked.
- [App routes](../server/src/app.ts), [operations](../server/src/operations.ts) and [shop types](../shared/src/index.ts) scope staff lists, role changes, suspension, shop management, session memberships, dashboard aggregates and reports to the relevant campus. Cross-campus student lookups for counter top-ups, walk-ins and replacement QR requests are rejected. This is not a complete audit of all multi-campus routes.
- [Authentication](../server/src/auth.ts) and [TOTP](../server/src/mfa.ts) use six digits, a 30-second step and a one-step clock tolerance. A conditional database update records the last accepted step. Password-only cookies cannot authorize enrolled users or administrators outside demo. The server returns HTTP 202 with mfaRequired and, on initial administrator setup, enrollment information. The client resubmits credentials with mfaCode. The server creates a session only after success.
- [Security endpoints](../server/src/readiness.ts) require a current password to begin setup. The server provides a setup key and account label without a current code. Confirmation rotates the session version and revokes prior sessions. [Recovery](../server/src/identity.ts) clears pending enrollment. [Log redaction](../server/src/infra.ts) covers pending MFA data.
- [Profile and QR controls](../client/src/Access.tsx), [sign-in](../client/src/main.tsx), [security settings](../client/src/ReadinessPages.tsx), [staff directory](../client/src/Reports.tsx), [shop onboarding](../client/src/Staff.tsx) and [error messages](../client/src/common.tsx) implement the user journeys. The QR is generated in the browser without transmitting its secret to a QR service.

## Migration and release checks

- Deploy the client and API together. Old clients expect shop creation and role grants to happen immediately. Existing memberships are retained. Review them before rollout.
- Hosted setup and enrolled keys are encrypted with a separate MFA_ENCRYPTION_KEY. Follow the [migration, lost-device and legacy recovery procedures](phase-1-release.md#existing-hosted-accounts) before rollout. Legacy factors remain blocked pending review.
- [Access tests](../server/test/access.test.ts), [API tests](../server/test/api.test.ts) and [release tests](../server/test/release.test.ts) passed on the clean local run. The [release checklist](phase-1-release.md) records the browser results and remaining operator checks.

## Reference documentation

Context7 supplied [Node.js Buffer encoding](https://github.com/nodejs/node/blob/v24.22.2/doc/api/buffer.md), [MongoDB collection operations](https://github.com/mongodb/node-mongodb-native/blob/main/docs/7.10/classes/Collection.html) and [qrcode.react 4.2.0](https://github.com/zpao/qrcode.react/blob/v4.2.0/README.md). Context7 served MongoDB driver 7.10 documentation for the installed 7.9.1 line. The authenticator tests use [RFC 6238 Appendix B](https://www.rfc-editor.org/rfc/rfc6238#appendix-B) with results reduced to six digits.
