# InfraGuard Twin — login fix and security review

Status: fixed in the local working copy only. The deployed Render site has **not** been changed.

## Root cause of the Gmail login failure

1. The app used Firebase Auth (`signInWithPopup`). Firebase requires the site's origin to be listed in
   Firebase Console > Authentication > Settings > Authorized domains. `infraguard-twin.onrender.com`
   was not listed, so sign-in failed with `auth/unauthorized-domain`.
2. The old code then fell back to a direct Google Identity Services (GIS) popup **after** the first
   Firebase promise rejected. That popup was opened after the user gesture had expired, so the browser
   blocked it (“popup was blocked inside the preview frame”). The fallback only made the error worse.
3. The old code requested 14 Gmail scopes, including scopes the OAuth consent screen may not have
   configured, which increases the chance of a scope/consent failure.
4. A hardcoded address (`mhmdaarif005@gmail.com`) was used as the sign-in hint and alert recipient
   fallback.

## What changed

### `src/lib/gmailAuth.ts`
- Removed the Firebase Auth dependency entirely. Sign-in now uses Google Identity Services directly
  (`google.accounts.oauth2.initTokenClient`), so it no longer depends on Firebase Auth's authorized-domains list.
- The Google popup is opened synchronously inside the click handler. No `await` happens before
  `requestAccessToken()`, which is what prevents the browser from blocking the fallback popup.
- Least-privilege login for alert dispatch: `gmail.send`, `userinfo.email`, `userinfo.profile`.
- The in-app Gmail mailbox uses an expanded set (`gmail.metadata`, `gmail.modify`, `gmail.send`,
  `gmail.compose`, `gmail.labels`, `userinfo.email`, `userinfo.profile`) and is requested on demand.
- If the mailbox gets a 403/permission error, the panel shows **Grant Gmail Read & Manage Access**,
  which re-authenticates with the full scope set and reloads the mailbox.
- Added readable errors for popup-blocked, popup-closed, access-denied, origin-mismatch, invalid-client,
  and invalid-scope cases.
- Sign-out revokes the token at Google and clears it from memory. The token is never stored in
  localStorage/cookie.
- Removed the hardcoded personal email fallback.

### `src/App.tsx`, `src/components/SettingsView.tsx`, `src/components/GmailWorkspacePanel.tsx`
- Replaced the Firebase `User` type with a local `User` type.
- Added full-access sign-in for the Gmail workspace panel and kept the dispatch sign-in send-only.
- Added the 403 detection and the “Grant Gmail Read & Manage Access” upgrade flow.
- The alert center keeps the send-only dispatch path.
- Added a shared default recipient (`23ec066@drngpit.ac.in`) used by the UI and server.
- Sign-in no longer uses the destination address as the Google login hint. It uses the signed-in Gmail
  account if known, so the user is not pushed into the wrong account.
- Sign-in no longer overwrites a configured recipient with the signed-in email. If no valid recipient
  exists, it defaults to `23ec066@drngpit.ac.in`.
- The demo critical-alert button in both Settings and the Alert Center now targets that address and uses
  the minimal `gmail.send` scopes.

### `src/lib/settingsDefaults.ts` (new) and `server/defaults.ts` (new)
- Single source of truth for the default work-email recipient, with an optional server-side
  `DEFAULT_GMAIL_RECIPIENT` environment override.

### `package.json` / `package-lock.json`
- Removed `firebase` (the source of the 4 high-severity audit findings in the old tree).
- Added `react-is` (Recharts 3 needs it at runtime; it was a missing peer dependency and broke the build).
- Removed the root `esbuild@0.25` pin that conflicted with Vite 8's esbuild 0.28.
- `npm audit --omit=dev` now reports **0 vulnerabilities**.

### `server.ts`
- Added a global API rate limit (300 req/min/IP) in addition to the existing ingest/dispatch/export limits.
- Added `Cache-Control: no-store` to API responses.
- Added HSTS in production.
- Health endpoint no longer exposes the SQLite path or sync-root filesystem path.
- Existing security headers (nosniff, referrer-policy, permissions-policy) and the HMAC one-click ack
  token remain.

## Verified locally (working copy)

- `npx tsc --noEmit` — pass.
- `npm run build` — pass (Vite/Rolldown production build).
- `npm audit --omit=dev` — 0 vulnerabilities.
- Local server: `GET /api/health` returns 200 with HSTS, `no-store`, and the security headers.
- Sign-in tests using a stubbed Google token (no real Google login performed):
  - Full mailbox sign-in: requests the 7 scopes, connects, loads messages/labels.
  - Dispatch-only sign-in: requests only `gmail.send` + userinfo scopes.
  - Minimal dispatch token + mailbox open: shows the 403 and the **Grant Gmail Read & Manage Access** button;
    clicking it requests the full scope set and loads the mailbox.
  - Popup-blocked error: readable message + **Open App in New Tab** link.
  - Origin-mismatch error: message naming Google Cloud Console > Credentials > Authorized JavaScript origins.
- Demo critical-alert flow:
  - Client captured request: `POST /api/notifications/send-realtime-test` with body
    `{"bridge_id":"BRG-GODAVARI-01","recipient":"23ec066@drngpit.ac.in"}` and
    `Authorization: Bearer fake-demo-token`, using the minimal scopes
    (`gmail.send`, `userinfo.email`, `userinfo.profile`).
  - Server route with no explicit recipient: response `recipient: 23ec066@drngpit.ac.in`.
    With a fake token it reached Gmail and got `401` (expected — this proves a real send requires a valid
    Google token; it also confirms the server default is not the old personal address).
- A real Google consent screen and a real delivery to 23ec066 were **not** performed because no Google
  account credentials were available. The flow is configured and verified to target 23ec066; the final
  click is “Sign In & Send Email” followed by the Google consent. The remaining manual step is the
  OAuth client origin/scopes configuration below.

## Manual configuration still required (one-time, Google Cloud)

The app no longer needs Firebase Auth, but it does need the Google OAuth client to allow the site origin:

1. Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client ID
   `259048695571-vgecu09n53dipmqdq4ofuc3sgdb9hdqc.apps.googleusercontent.com`.
2. **Authorized JavaScript origins**: add
   - `https://infraguard-twin.onrender.com`
   - `http://localhost:3000` (local testing)
3. **OAuth consent screen**: make sure the scopes are available. Dispatch needs
   `gmail.send`, `userinfo.email`, `userinfo.profile`. The mailbox panel additionally needs
   `gmail.metadata`, `gmail.modify`, `gmail.compose`, and `gmail.labels`. If the app is in Testing
   mode, add your Google account as a test user.

The current blocker is Google's Testing-mode consent screen: for an account that is not on the
test-user list, Google shows "Access blocked ... has not completed the Google verification process"
(Error 403). That is a Console setting, not an app bug. Add the account under Test users for quick
access, or publish the app. Publishing may require Google verification for the restricted
`gmail.send` scope before all accounts can use it.
4. If you still use Firebase Auth anywhere else, add `infraguard-twin.onrender.com` under
   Firebase Console > Authentication > Settings > Authorized domains. This app no longer calls it.

After the code is synced to the repo, Render rebuilds and the deployed login will use the new GIS flow.
Until then, the deployed site (and your screenshot) will keep showing the old Firebase error.

## Security review notes / recommendations

Fixed or hardened:
- Removed the unused Firebase dependency and its high-severity audit findings.
- Least-privilege scopes for the dispatch path; full mailbox scopes are opt-in.
- Access token held in memory only; revoked on sign-out.
- Removed the hardcoded personal email.
- Global API rate limiting, `Cache-Control: no-store`, HSTS, and reduced health-data exposure.
- Existing parameterized SQL, HMAC ack tokens, origin checks, and outbound-webhook private-IP blocking were reviewed and are sound for their intended use.

### Account storage (this pass)

- `POST /api/auth/session` accepts only a Google access token in the `Authorization: Bearer` header, verifies it server-side with Google's userinfo endpoint, and upserts a `users` row plus a `signin_events` row in SQLite. The token is never stored or logged.
- Stored fields are minimal: normalized lowercase email, Google `sub`, display name, photo URL, email-verified flag, provider, created/last-seen timestamps, and sign-in count. No IP, user agent, or additional Gmail profile data.
- The endpoint is rate-limited to 20 requests/minute per IP and returns generic errors. It does not expose a user directory; missing or invalid tokens return 401 without revealing whether an account exists.
- `users.email` is `COLLATE NOCASE UNIQUE`; the upsert keys on Google `sub` first, then normalized email, so repeat sign-ins increment `signin_count` and append an event instead of creating duplicates.
- The Gmail access token remains in browser memory only. A page reload signs the user out; the app deliberately does not persist the token in localStorage, a cookie, or the database. Account details persist; the bearer credential does not.
- Residual risk: this records identity, not an authenticated server-side session. The existing unauthenticated `/api` routes remain open (see above). If real sessions are added later, use HttpOnly/Secure/SameSite cookies and CSRF protection; never store the Gmail token in a cookie.

### Shared SMTP mailbox (this pass)
- `server/mailer.ts` reads `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_FROM_NAME`, and `MAIL_REPLY_TO`. When all SMTP credentials are present, `pipeline.ts` sends alert, escalation, digest, and demo email through Nodemailer/SMTP and no longer requires a Gmail OAuth token.
- If SMTP is not configured, the existing per-user Gmail API path is unchanged. The mailer does not fall back from SMTP to Gmail if SMTP is configured but fails, so a misconfigured shared mailbox is visible in the notification log instead of silently switching transports.
- The notification log now records `mailer` (`smtp`, `gmail`, `dry_run`, or null). `GET /api/notifications/mailer-status` reports whether the shared mailbox is ready and whether the no-Google demo gate is enabled; it never returns the password.
- Recipient selection, escalation targeting (same assigned handler, then escalation fallback), Telegram/WhatsApp routing, and ack links are untouched. SMTP changes only the email sender/transport. The From name defaults to `InfraGuard-Hermes-Bridge-Dispatcher`.
- `ENABLE_SHARED_DEMO_SEND=true` allows the in-app demo button to send without Google. This is a demo gate, not authentication; it remains rate-limited, but it can send mail to the configured primary recipient. Keep it false on public internet unless you add real authentication or a stronger gate.
- Residual risks: the SMTP password is a live mailbox credential and must be stored only in Render/host environment variables, never in the repo or client. Use a dedicated mailbox/app password, rotate it if leaked, and configure SPF/DKIM/DMARC for the sending domain to avoid spam filtering. Gmail SMTP has daily recipient/message limits; verify current Google limits for your account. A shared sender changes the From address, so any handler filters/reply expectations based on the old Gmail sender need review. Replies go to `MAIL_REPLY_TO` (default the shared sender), not the original Gmail account.

### Email-code sign-in (this pass)

- `server/emailOtp.ts` implements `POST /api/auth/email/otp/send` and `POST /api/auth/email/otp/verify`. Codes are 6 digits, HMAC-SHA256-hashed, expire after 5 minutes, and are rate-limited to a 30-second resend cooldown, 5 sends per hour per email, and 5 failed attempts. Responses are generic so the endpoint does not reveal whether an account exists.
- A successful verification creates a 7-day HttpOnly `ig_session` cookie (signed by a random 32-byte token; only its SHA-256 hash is stored). `GET /api/auth/me` and `POST /api/auth/logout` use the same session. The cookie is `SameSite=Lax` and `Secure` in production or when the request is HTTPS.
- Email sign-in requires the shared SMTP mailbox, and the code is delivered through it. It does not read, send from, or authorize any Gmail account. It is separate from the existing Google/Gmail workspace sign-in: Google sign-in remains available for the Gmail workspace, and email sign-in gives an app session plus the shared-mailbox demo.
- `ENABLE_SHARED_DEMO_SEND` still controls the no-session demo button. An email session also enables that button, but it does not unlock the Gmail workspace, Google APIs, alert actions, scenario triggers, settings, or telemetry ingest. Those routes remain open/unauthenticated as documented below.
- Residual risks: a shared mailbox can send mail on behalf of the site, so keep its credential in the host environment and rotate it if leaked. Email-code sign-in is a convenience demo session, not a replacement for real authentication on the rest of the app; treat any route that matters as needing a real auth layer. `MAIL_OTP_MOCK` prints codes in the log and must stay off in production.

Still a deployment decision (not silently changed, because it would alter the hardware/demo flow):
- **Most `/api` routes have no authentication.** The app is currently an open dashboard. Live email can use a configured shared SMTP mailbox without a Gmail token, but alert actions, scenario triggers, settings, and telemetry ingest
  do not. If this is exposed beyond your LAN/VPN, put it behind an authenticating reverse proxy or add a
  shared API key for write/ingest routes. Treat `/api/ingest` as especially sensitive: anyone who can
  reach it can inject telemetry and trigger alerts.
- **Webhook SSRF/DNS rebinding:** `isValidOutboundWebhookUrl` blocks obvious private IPs but does not
  resolve DNS or disable redirects. For production, require HTTPS, resolve DNS and reject
  private/link-local/metadata addresses, and re-check after redirects. MQTT intentionally connects to a
  configured broker; restrict who can configure it.
- **No Content-Security-Policy** yet. If you add one, allow `self`, Google GIS/OAuth, Gmail/Google APIs,
  and the font hosts, then test the sign-in popup.
- The Firebase API key in `firebase-applet-config.json` is public by design, but the Firebase SDK is no
  longer used. You can trim that file to just `oAuthClientId` if you want to reduce clutter.

## Files changed in this working copy

- `src/lib/gmailAuth.ts`
- `src/lib/settingsDefaults.ts` (new)
- `src/App.tsx`
- `src/components/SettingsView.tsx`
- `src/components/GmailWorkspacePanel.tsx`
- `src/types/infraguard.ts`
- `SECURITY_REVIEW.md`
- `package.json`
- `package-lock.json` (new)
- `server.ts`
- `server/db.ts`
- `server/mailer.ts` (new)
- `server/pipeline.ts`
- `server/emailOtp.ts` (new)
- `server/defaults.ts` (new)
- `.env.example`