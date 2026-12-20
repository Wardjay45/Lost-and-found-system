# Mobile email verification and password recovery

New registrations continue to require the existing school Google proof. After the profile form, the API emails a six-digit code and returns a limited challenge, not a session. The user account is inserted only after email verification succeeds. Existing accounts retain their current access and school Google sign-in. There is no administrator-created-account or web recovery UI in this change.

## Gmail sender setup

1. Use a dedicated project Gmail account. Turn on Google 2-Step Verification and generate an App Password. Some managed school/work accounts do not allow App Passwords. See [Google's instructions](https://support.google.com/accounts/answer/185833).
2. Set `GMAIL_USER` to that account and `GMAIL_APP_PASSWORD` to its App Password in the ignored `server/.env`. Never use the ordinary Google password. Never put either credential in mobile configuration, screenshots, Git, or chat.
3. Keep the existing strong `JWT_SECRET`. Optionally set a separate random `EMAIL_CODE_SECRET`; otherwise code hashing uses the JWT secret with purpose separation. Keep this secret consistent across API instances.
4. For hosted use, set the same variables in the backend hosting environment. Gmail uses encrypted SMTP at `smtp.gmail.com:465`; the host must permit this connection. No custom domain is required. Gmail applies sending limits and can block SMTP sign-ins; confirm real receipt on a designated testing inbox before distributing the APK. SMTP acceptance alone does not prove inbox delivery.

The HTML and plain-text templates use Lost & Found branding, the existing project logo as an inline attachment, purpose-specific instructions and a ten-minute expiry. Codes and passwords are never printed or returned to clients. No email is sent just by starting the server or running tests.

## Rollout

1. Install the API dependencies with `npm ci` in `server/`.
2. Apply `supabase/migrations/20261210010000_mobile_email_auth.sql` to the intended Supabase database after `server/secure-data-access.sql`. This is a production database action; review and authorize it for that environment separately. The migration is repeatable, adds email challenges/session versions, and preserves existing accounts. Creating tables from the base schema alone does not install the RPCs.
3. Configure Gmail credentials and deploy/restart the API. The local Express background embedding poller is unrelated to this feature; do not start it just for testing email auth against live data.
4. Reload the development mobile bundle or create a new production APK with the existing signing credentials and a higher version code. Old installed APKs do not acquire the new verification screens automatically. Older clients cannot finish new registrations once the server requires email codes; existing sign-in remains supported.
5. Use a designated school Google account for the real registration test. Use isolated or designated evaluation accounts for password resets. The automatic tests use disposable PostgreSQL and a replaced mail transport; they do not send email or write to Supabase.

## API and safeguards

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/google/signup` (and `/signup`) | Verify Google proof/profile fields, hash the password, prepare an email challenge; HTTP 202 |
| `POST /api/auth/email/verify` | Consume registration code and create the account/session |
| `POST /api/auth/email/resend` | Replace the previous challenge and email a new code |
| `POST /api/auth/password/forgot` | Request a reset for an active campus-user account |
| `POST /api/auth/password/reset` | Consume the code and atomically replace the app password |

Codes expire after ten minutes. Each challenge permits five guesses, each email/purpose permits five sends per hour, and sends have a sixty-second cooldown. Resends invalidate the previous challenge. PostgreSQL row/advisory locks enforce these rules across API instances. Pending passwords are bcrypt hashes; codes are HMAC-SHA256 hashes bound to the random challenge ID and purpose. Challenge storage and RPCs are inaccessible to anonymous/authenticated database clients. Old pending rows are removed after a day when another challenge is issued; successfully used/failed-delivery registration payloads are cleared immediately.

Reset responses use the same generic message for unknown, suspended and administrator accounts. This mobile flow only resets active `student` accounts. It changes the application's password, not the school's Google password. Passwords use the existing six-character/72-byte bcrypt policy. Reset and session-version increment happen in the same transaction; previous password, Google and legacy version-zero sessions then fail server authorization. New sign-ins use the current version. Registration and successful resets record audit entries without the code or password.

## Acceptance checks

- Sign up: no account or full session before correct verification; receive the branded email; verify and enter the app.
- Reject incorrect, expired, exhausted and reused codes. Confirm resend cooldown and that old codes stop working after resend.
- Reset: receive code, reject mismatched password confirmation, save the new password, return to sign-in, reject the old password and previously issued sessions.
- Confirm generic handling for an unknown email and useful retry feedback for offline/SMTP failures.
- On Android, check code autofill/paste, back navigation, keyboard visibility and repeated taps. Repeat at enlarged text sizes and in high contrast, including TalkBack labels and success/error announcements.

Automated checks: `npm test` in `mobile/` and `server/`; mobile Android bundle export. Device rendering and actual inbox delivery must be verified separately after configuration.

## Production activation: 10 December 2026

The migration and Gmail Production Secrets are installed for the existing campus API. The tested production deployment `dpl_GR3ymrym6eYYf25xRMo11CaQGmJ9` was promoted to `https://lost-found-admin-eta.vercel.app`. It uses the previous production commit with authentication changes only; the isolated server suite passed 94 tests and the web build passed.

Live checks confirmed both new user columns, private challenge storage, restricted RPC execution, public recovery/verification validation, and healthy API responses. A reset email for the designated campus account was accepted by Gmail through this exact deployment before promotion. The account password was left unchanged. Inbox receipt and the real mobile signup/reset completion remain user acceptance checks. Build 8 already contains the email-code screens; no APK rebuild is required for this backend activation.
