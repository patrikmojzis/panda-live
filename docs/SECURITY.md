# Security

This app is public-web shaped. Treat it like it can be poked by bored people and unlucky tabs.

## Auth

- Email OTP is invite-gated through `PANDA_LIVE_INVITE_EMAILS`.
- Passkey setup is required before Live can start.
- Websocket Live streams use the Better Auth session cookie and require an existing passkey.

## Secrets

Never expose these to the browser:

- `SPEECHMATICS_API_KEY`
- `RESEND_API_KEY`
- `BETTER_AUTH_SECRET`
- Gateway client secrets saved through Settings or `pnpm gateway:bind`

`.env` and `.env.*` are ignored by git and Docker builds. Keep `.env.example` only.

## Gateway Credentials

Gateway credentials live in `live_gateway_bindings`, one row per Better Auth user. There is no env-level Gateway credential fallback.

Gateway client secrets are encrypted with `GATEWAY_BINDING_ENCRYPTION_KEY` before being stored. Keep that key outside the database and rotate bindings if it leaks.

## Websocket Controls

- Websocket origin must match `WEB_ORIGIN`.
- Each user is limited by `LIVE_MAX_ACTIVE_STREAMS_PER_USER`.
- Live sessions stop after `LIVE_SESSION_MAX_MS`.
- Client and API both apply websocket backpressure guards.
- The API does not accept raw audio uploads over HTTP.

## Gateway Controls

- Gateway requests have `GATEWAY_REQUEST_TIMEOUT_MS`.
- Idempotency keys are deterministic per transcript sequence range.
- Event payloads are capped by each binding's `text_max_bytes`.
- The app sends transcript text only, not raw audio.
- Transcript rows are deleted after each Gateway delivery attempt and again when the session stops.

## Headers

The API adds:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`

The web nginx container also denies framing and restricts browser permissions.

## Known Gaps

- No managed secret-store integration for Gateway credentials yet.
- No full audit log for auth/account changes yet.
