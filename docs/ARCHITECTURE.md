# Architecture

Panda Live is split into a browser client and API backend. It is intentionally separate from `panda-agent`; the only product contract is Gateway event injection.

## Components

- `apps/web`: React app, auth screens, Live orb UI, Gateway settings, browser microphone capture, silence bouncer, websocket client.
- `apps/api`: Fastify API, Better Auth integration, Gateway settings endpoints, websocket stream proxy, Speechmatics connection, transient transcript buffering, Gateway delivery.
- `packages/shared`: Zod schemas and shared response types.
- `docker`: nginx config for the web container.

## Audio Path

1. User starts Live.
2. API creates `live_sessions` row.
3. Browser opens `/api/live/sessions/:id/stream`.
4. Browser microphone frames are analyzed locally.
5. If room sound crosses the benevolent threshold, audio gate opens.
6. API forwards PCM16 frames to Speechmatics realtime.
7. Speechmatics returns final transcript events only.
8. API briefly persists transcript events for sequencing/idempotency.
9. API buffers transcript events into context packets.
10. API sends Gateway `meeting.transcript` events.
11. API deletes transcript rows after each Gateway delivery attempt.

The browser-side silence logic is not trying to segment sentences. It only decides whether the room is basically silent so we avoid paying for long silent stretches.

## Gateway Packets

Gateway packets are not raw utterances. They are buffered meeting context.

Defaults:

- min chars: `500`
- min words: `80`
- force min chars: `40`
- max wait: `45s`
- max packet chars: `1800`

Every packet uses an idempotency key:

```text
live:{sessionId}:stream:{firstSequence}-{lastSequence}:{sha12}
```

## Speaker Labels

Speechmatics diarization is enabled with `SPEECHMATICS_DIARIZATION=speaker`. The app treats labels as hints, not identity. `Speaker 1` is not "Patrik" unless a later product layer maps it.

## Data Model

- `live_sessions`: one Live session per start click.
- `live_transcript_events`: transient final transcript segments from Speechmatics.
- `live_gateway_bindings`: per-user Gateway credentials and event defaults; client secrets are encrypted.

No raw audio is stored.

## Current Tradeoffs

- Audio processing uses `ScriptProcessorNode`; it works, but `AudioWorklet` is the better future path.
- Gateway delivery is one-way HTTP. No websocket contract with Panda Gateway.
- Gateway settings are self-serve per user; there is no separate admin surface yet.
