# Panda Live

Panda Live is a standalone web app for temporary shared context. Start Live, keep working or meeting, and Panda receives enough transcript context to answer later without the human retelling the whole thing.

This repo is not a meeting recorder first. Recording is only the input. The product is: "I was there enough to understand what you mean later."

## Stack

- Vite + React web client
- Fastify API with websocket streaming
- Better Auth email OTP bootstrap + required passkey
- Postgres
- Speechmatics realtime transcription with optional speaker labels
- Panda Gateway injection via OAuth client credentials
- Docker Compose for local/prod-shaped runs

## Runtime Flow

```mermaid
flowchart LR
  browser["Browser mic + silence bouncer"] --> api["Panda Live API websocket"]
  api --> speechmatics["Speechmatics realtime"]
  speechmatics --> api
  api --> db["Postgres transient transcript buffer"]
  api --> gateway["Panda Gateway /v1/events"]
  gateway --> agent["Panda agent"]
```

The browser sends audio only while the room is not basically silent. Speechmatics returns final transcript events. The API keeps transcript rows only long enough to buffer a Gateway packet, then deletes them.

## Local Dev

```sh
cp .env.example .env
pnpm install
pnpm db:setup
pnpm dev
```

Default URLs:

- Web: `http://localhost:5173`
- API: `http://localhost:4000`
- Health: `http://localhost:4000/health`

By default `.env.example` uses `postgresql:///panda_dev`. To use the optional Docker Postgres:

```sh
docker compose --profile local-db up -d postgres
```

Then set:

```sh
DATABASE_URL=postgres://panda_live:panda_live@localhost:55432/panda_live
```

Without `RESEND_API_KEY`, OTP codes are printed in the API log in development only. Production refuses to start without Resend.

## Required Secrets

- `BETTER_AUTH_SECRET`
- `DATABASE_URL`
- `SPEECHMATICS_API_KEY`
- `GATEWAY_BINDING_ENCRYPTION_KEY`
- `RESEND_API_KEY` for real email OTP delivery
- Gateway credentials in `live_gateway_bindings`, one row per user

Browser clients never receive Speechmatics or Gateway secrets.

## Gateway Binding

Each Better Auth user gets its own Gateway source. In the app, open **Settings** and save:

- Gateway URL
- client ID
- client secret
- event type, usually `meeting.transcript`
- delivery, usually `wake`

The client secret is encrypted server-side and never shown back to the browser.

You can also bind a user from the CLI:

```sh
pnpm gateway:bind -- \
  --user-id better-auth-user-id \
  --gateway-url http://localhost:8094 \
  --client-id pgc_... \
  --client-secret pgs_... \
  --event-type meeting.transcript \
  --delivery wake
```

The CLI encrypts the Gateway client secret before saving it.

If no row exists for the signed-in user, Live still records/transcribes, but Gateway delivery is skipped.

## Meeting Batching

Current defaults are intentionally meeting-friendly:

- send when context reaches `LIVE_CONTEXT_MIN_CHARS=500`
- or reaches `LIVE_CONTEXT_MIN_WORDS=80`
- or force after `LIVE_CONTEXT_MAX_MS=45000` if at least `LIVE_CONTEXT_FORCE_MIN_CHARS=40`
- cap one Gateway packet around `LIVE_CONTEXT_MAX_CHARS=1800`

The point is to avoid tiny ASR crumbs while still giving the agent regular perception.

## Docker

Build:

```sh
docker compose build
```

Run API + web:

```sh
docker compose up
```

Run with local Postgres too:

```sh
docker compose --profile local-db up
```

For production, point `DATABASE_URL` at external Postgres and set the browser-facing auth/passkey origins:

```sh
BETTER_AUTH_URL=https://live.salespanda.app
WEB_ORIGIN=https://live.salespanda.app
PASSKEY_RP_ID=live.salespanda.app
PASSKEY_ORIGIN=https://live.salespanda.app
```

Set up the database schema before starting the API:

```sh
pnpm db:setup
```

## Verification

```sh
pnpm typecheck
pnpm build
docker compose config
```

See also:

- [Architecture](docs/ARCHITECTURE.md)
- [Security](docs/SECURITY.md)
- [GitHub Readiness](docs/GITHUB_READINESS.md)
