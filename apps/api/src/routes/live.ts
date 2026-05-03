import type {FastifyBaseLogger, FastifyInstance} from "fastify";
import WebSocket, {type RawData} from "ws";
import {z} from "zod";
import {gatewaySettingsInputSchema, gatewaySettingsResponseSchema, liveSessionDetailSchema} from "@panda-live/shared";
import {db} from "../db.js";
import {env} from "../env.js";
import {
  getGatewayConfigForUser,
  sendGatewayEvent,
  testGatewayConfig,
  textSha256,
  toIsoWithOffset,
  type GatewayConfig,
} from "../gateway.js";
import {encryptGatewayClientSecret} from "../secret-crypto.js";
import {getPasskeySessionUser, requirePasskeySession} from "../session.js";

const paramsSchema = z.object({
  id: z.string().uuid(),
});

const gatewaySettingsBodySchema = gatewaySettingsInputSchema.extend({
  clientSecret: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).max(2048).optional()),
  textMaxBytes: z.coerce.number().int().min(1024).max(64 * 1024),
}).refine((value) => isAllowedGatewayUrl(value.gatewayUrl), {
  path: ["gatewayUrl"],
  message: "Gateway URL must use HTTPS in production, except loopback.",
});

const SENT_FINGERPRINT_LIMIT = 2_048;
const MAX_AUDIO_FRAME_BYTES = 64 * 1024;
const MAX_CONTROL_FRAME_BYTES = 4 * 1024;
const activeLiveStreamsByUser = new Map<string, number>();

type TranscriptSegment = {
  speakerLabel: string | null;
  text: string;
  occurredAt: string;
  confidence: number | null;
};

type StreamingTranscriptResult = {
  segment: TranscriptSegment;
  speechFinal: boolean;
};

type PersistedTranscriptSegment = TranscriptSegment & {
  sequence: string;
};

type SpeechmaticsMessage = Record<string, unknown> & {
  message?: unknown;
};

type GatewayBindingRow = {
  user_id: string;
  gateway_url: string;
  client_id: string;
  client_secret_ciphertext: string;
  event_type: string;
  delivery: "queue" | "wake";
  text_max_bytes: number;
  updated_at: Date | string;
};

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function mapSession(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    status: row.status as "active" | "stopped" | "failed",
    title: row.title === null ? null : String(row.title),
    startedAt: toIso(row.started_at),
    stoppedAt: row.stopped_at === null ? null : toIso(row.stopped_at),
  };
}

function mapTranscript(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    sequence: Number(row.sequence),
    type: row.type as "transcript.segment" | "system.notice",
    speakerLabel: row.speaker_label === null ? null : String(row.speaker_label),
    text: String(row.text),
    occurredAt: toIso(row.occurred_at),
  };
}

function emptyGatewaySettings() {
  return {
    configured: false,
    gatewayUrl: null,
    clientId: null,
    eventType: null,
    delivery: null,
    textMaxBytes: null,
    updatedAt: null,
  };
}

function mapGatewaySettings(row: GatewayBindingRow | undefined) {
  if (!row) {
    return emptyGatewaySettings();
  }

  return {
    configured: true,
    gatewayUrl: row.gateway_url,
    clientId: row.client_id,
    eventType: row.event_type,
    delivery: row.delivery,
    textMaxBytes: row.text_max_bytes,
    updatedAt: toIso(row.updated_at),
  };
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  return normalized === "localhost" || normalized.endsWith(".localhost") || normalized === "127.0.0.1" || normalized === "::1";
}

function isAllowedGatewayUrl(value: string): boolean {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return false;
  }
  if (env.NODE_ENV !== "production") {
    return true;
  }
  return url.protocol === "https:" || isLoopbackHost(url.hostname);
}

async function getGatewayBindingRow(userId: string): Promise<GatewayBindingRow | undefined> {
  const result = await db.query<GatewayBindingRow>(
    `SELECT user_id, gateway_url, client_id, client_secret_ciphertext, event_type, delivery, text_max_bytes, updated_at
     FROM live_gateway_bindings
     WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function addSeconds(iso: string, seconds: unknown): string {
  const offsetMs = typeof seconds === "number" && Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
  return new Date(new Date(iso).getTime() + offsetMs).toISOString();
}

function toSocketBuffer(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    const chunks = data.map(toSocketBuffer).filter((chunk): chunk is Buffer => chunk !== null);
    return Buffer.concat(chunks);
  }
  return null;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return Buffer.alloc(0);
}

function parseJsonMessage(data: RawData): unknown {
  try {
    return JSON.parse(rawDataToBuffer(data).toString("utf8"));
  } catch {
    return null;
  }
}

function socketJson(socket: {send(payload: string): void}, payload: Record<string, unknown>) {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // The peer may have closed between async transcript callbacks. Nothing useful to do.
  }
}

function acquireActiveLiveStream(userId: string): (() => void) | null {
  const current = activeLiveStreamsByUser.get(userId) ?? 0;
  if (current >= env.LIVE_MAX_ACTIVE_STREAMS_PER_USER) {
    return null;
  }

  activeLiveStreamsByUser.set(userId, current + 1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const next = (activeLiveStreamsByUser.get(userId) ?? 1) - 1;
    if (next <= 0) {
      activeLiveStreamsByUser.delete(userId);
      return;
    }
    activeLiveStreamsByUser.set(userId, next);
  };
}

function isAllowedSocketOrigin(origin: unknown): boolean {
  return typeof origin === "string" && origin === env.WEB_ORIGIN;
}

function transcriptWordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function normalizeTranscriptText(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function hasTranscriptText(text: string): boolean {
  return normalizeTranscriptText(text).length > 0;
}

function isGatewayContextReady(text: string, ageMs: number, force: boolean): boolean {
  const normalized = normalizeTranscriptText(text);
  const wordCount = transcriptWordCount(normalized);
  if (normalized.length >= env.LIVE_CONTEXT_MIN_CHARS || wordCount >= env.LIVE_CONTEXT_MIN_WORDS) {
    return true;
  }
  if (text.length >= env.LIVE_CONTEXT_MAX_CHARS) {
    return true;
  }
  if (ageMs >= env.LIVE_CONTEXT_MAX_MS && normalized.length >= env.LIVE_CONTEXT_FORCE_MIN_CHARS) {
    return true;
  }
  return force && normalized.length >= env.LIVE_CONTEXT_FORCE_MIN_CHARS;
}

function joinTranscriptText(segments: TranscriptSegment[]): string {
  return segments
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatTranscriptLines(segments: TranscriptSegment[]): string {
  const groups: Array<{speaker: string; startedAt: string; endedAt: string; parts: string[]}> = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) {
      continue;
    }

    const speaker = segment.speakerLabel ?? "Speaker";
    const previous = groups.at(-1);
    if (previous?.speaker === speaker) {
      previous.endedAt = segment.occurredAt;
      previous.parts.push(text);
      continue;
    }

    groups.push({speaker, startedAt: segment.occurredAt, endedAt: segment.occurredAt, parts: [text]});
  }

  return groups
    .map((group) => {
      const time =
        group.startedAt === group.endedAt
          ? toIsoWithOffset(group.startedAt)
          : `${toIsoWithOffset(group.startedAt)} - ${toIsoWithOffset(group.endedAt)}`;
      return `[${time}] ${group.speaker}: ${group.parts.join(" ").replace(/\s+/g, " ")}`;
    })
    .join("\n")
    .trim();
}

function appendSpeechmaticsToken(text: string, token: string): string {
  if (!text) {
    return token;
  }
  if (/^[.,!?;:%)]$/.test(token)) {
    return `${text}${token}`;
  }
  if (/^[(]$/.test(token)) {
    return `${text} ${token}`;
  }
  return `${text} ${token}`;
}

function averageConfidence(results: unknown[]): number | null {
  const confidences = results
    .map((result) => {
      if (!isRecord(result) || !Array.isArray(result.alternatives)) {
        return null;
      }
      const alternative = result.alternatives.find(isRecord);
      return typeof alternative?.confidence === "number" ? alternative.confidence : null;
    })
    .filter((confidence): confidence is number => confidence !== null);

  if (confidences.length === 0) {
    return null;
  }
  return confidences.reduce((sum, confidence) => sum + confidence, 0) / confidences.length;
}

function transcriptFromSpeechmaticsResults(results: unknown[]): string {
  return results
    .map((result) => {
      if (!isRecord(result) || !Array.isArray(result.alternatives)) {
        return "";
      }
      const alternative = result.alternatives.find(isRecord);
      return typeof alternative?.content === "string" ? alternative.content : "";
    })
    .filter(Boolean)
    .reduce(appendSpeechmaticsToken, "")
    .trim();
}

function getSpeechmaticsContent(result: Record<string, unknown>): string {
  if (!Array.isArray(result.alternatives)) {
    return "";
  }
  const alternative = result.alternatives.find(isRecord);
  return typeof alternative?.content === "string" ? alternative.content : "";
}

function formatSpeechmaticsSpeaker(speaker: unknown): string | null {
  if (typeof speaker === "number" && Number.isFinite(speaker)) {
    return `Speaker ${speaker + 1}`;
  }
  if (typeof speaker !== "string" || !speaker.trim()) {
    return null;
  }

  const trimmed = speaker.trim();
  const numbered = /^S(\d+)$/i.exec(trimmed);
  return numbered ? `Speaker ${numbered[1]}` : trimmed;
}

function extractSpeechmaticsSpeakerSegments(results: unknown[], streamStartedAt: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];

  for (const result of results) {
    if (!isRecord(result)) {
      continue;
    }

    const content = getSpeechmaticsContent(result);
    if (!content) {
      continue;
    }

    const isPunctuation = /^[.,!?;:%)]$/.test(content);
    const speaker = formatSpeechmaticsSpeaker(result.speaker);
    const speakerLabel = speaker ?? (isPunctuation ? (segments.at(-1)?.speakerLabel ?? null) : null);
    const previous = segments.at(-1);

    if (previous && previous.speakerLabel === speakerLabel) {
      previous.text = appendSpeechmaticsToken(previous.text, content);
      continue;
    }

    segments.push({
      speakerLabel,
      text: content,
      occurredAt: addSeconds(streamStartedAt, result.start_time),
      confidence: averageConfidence([result]),
    });
  }

  return segments.filter((segment) => segment.text.trim());
}

function extractSpeechmaticsTranscripts(message: unknown, streamStartedAt: string): StreamingTranscriptResult[] {
  if (!isRecord(message) || message.message !== "AddTranscript") {
    return [];
  }

  const metadata = isRecord(message.metadata) ? message.metadata : {};
  const results = Array.isArray(message.results) ? message.results : [];
  const hasSpeakerLabels = results.some((result) => isRecord(result) && formatSpeechmaticsSpeaker(result.speaker));
  const speakerSegments = hasSpeakerLabels ? extractSpeechmaticsSpeakerSegments(results, streamStartedAt) : [];
  if (speakerSegments.length > 0) {
    return speakerSegments.map((segment) => ({segment, speechFinal: true}));
  }

  const transcript =
    typeof metadata.transcript === "string" && metadata.transcript.trim()
      ? metadata.transcript.trim()
      : transcriptFromSpeechmaticsResults(results);

  if (!transcript) {
    return [];
  }

  const firstWord = results.find(
    (result) => isRecord(result) && typeof result.start_time === "number",
  ) as Record<string, unknown> | undefined;
  const startTime = typeof metadata.start_time === "number" ? metadata.start_time : firstWord?.start_time;

  return [
    {
      segment: {
        speakerLabel: null,
        text: transcript,
        occurredAt: addSeconds(streamStartedAt, startTime),
        confidence: averageConfidence(results),
      },
      speechFinal: true,
    },
  ];
}

async function persistStreamingTranscript(input: {
  sessionId: string;
  segments: TranscriptSegment[];
  provider: string;
}): Promise<PersistedTranscriptSegment[]> {
  if (input.segments.length === 0) {
    return [];
  }

  const values: unknown[] = [];
  const placeholders = input.segments.map((segment, index) => {
    const offset = index * 5;
    values.push(
      input.sessionId,
      segment.speakerLabel,
      segment.text,
      JSON.stringify({confidence: segment.confidence, provider: input.provider}),
      segment.occurredAt,
    );
    return `($${offset + 1}, 'transcript.segment', $${offset + 2}, $${offset + 3}, $${offset + 4}::jsonb, $${offset + 5})`;
  });

  const inserted = await db.query<{sequence: string}>(
    `INSERT INTO live_transcript_events (
       session_id, type, speaker_label, text, payload, occurred_at
     )
     VALUES ${placeholders.join(", ")}
     RETURNING sequence`,
    values,
  );

  return input.segments.map((segment, index) => ({...segment, sequence: inserted.rows[index]?.sequence ?? "0"}));
}

async function deletePersistedTranscriptSegments(sessionId: string, segments: PersistedTranscriptSegment[]): Promise<void> {
  const sequences = segments.map((segment) => segment.sequence).filter(Boolean);
  if (sequences.length === 0) {
    return;
  }

  await db.query(
    `DELETE FROM live_transcript_events
     WHERE session_id = $1 AND sequence = ANY($2::bigint[])`,
    [sessionId, sequences],
  );
}

async function deleteLiveSessionTranscript(sessionId: string): Promise<void> {
  await db.query("DELETE FROM live_transcript_events WHERE session_id = $1", [sessionId]);
}

async function purgeExpiredTranscriptEvents(): Promise<void> {
  const retentionSeconds = Math.ceil(env.LIVE_TRANSCRIPT_RETENTION_MS / 1000);
  await db.query(
    `DELETE FROM live_transcript_events
     WHERE created_at < now() - ($1::integer * interval '1 second')`,
    [retentionSeconds],
  );
}

async function sendStreamingTranscriptToGateway(input: {
  sessionId: string;
  segments: PersistedTranscriptSegment[];
  gatewayConfig: GatewayConfig | null;
  log: FastifyBaseLogger;
}) {
  const firstSegment = input.segments[0];
  if (!firstSegment) {
    return null;
  }

  const text = formatTranscriptLines(input.segments);
  if (!text.trim()) {
    return null;
  }

  const firstSequence = firstSegment.sequence;
  const lastSequence = input.segments.at(-1)?.sequence ?? firstSequence;
  const result = await sendGatewayEvent({
    config: input.gatewayConfig,
    occurredAt: toIsoWithOffset(new Date()),
    text,
    idempotencyKey: `live:${input.sessionId}:stream:${firstSequence}-${lastSequence}:${textSha256(text).slice(0, 12)}`,
  });
  input.log.info(
    {
      sessionId: input.sessionId,
      firstSequence,
      lastSequence,
      charCount: text.length,
      byteCount: Buffer.byteLength(text, "utf8"),
      wordCount: transcriptWordCount(normalizeTranscriptText(text)),
      sent: result.sent,
      delivery: result.sent ? result.delivery : null,
      gatewayEventId: result.sent ? result.eventId : null,
      accepted: result.sent ? result.accepted : null,
      reason: result.sent ? null : result.reason,
      gatewayConfigured: Boolean(input.gatewayConfig),
    },
    "Gateway live context delivery finished.",
  );
  return result;
}

export async function liveRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get("/api/live/gateway-settings", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    const row = await getGatewayBindingRow(user.id);
    return gatewaySettingsResponseSchema.parse({settings: mapGatewaySettings(row)});
  });

  fastify.post("/api/live/gateway-settings", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    const parsed = gatewaySettingsBodySchema.safeParse(request.body);
    if (!parsed.success) {
      await reply.status(400).send({error: "Invalid Gateway settings."});
      return;
    }

    const existing = await getGatewayBindingRow(user.id);
    if (!existing && !parsed.data.clientSecret) {
      await reply.status(400).send({error: "Gateway client secret is required."});
      return;
    }

    const clientSecretCiphertext = parsed.data.clientSecret
      ? encryptGatewayClientSecret(parsed.data.clientSecret)
      : existing?.client_secret_ciphertext;

    if (!clientSecretCiphertext) {
      await reply.status(400).send({error: "Gateway client secret is required."});
      return;
    }

    const result = await db.query<GatewayBindingRow>(
      `INSERT INTO live_gateway_bindings (
         user_id, gateway_url, client_id, client_secret_ciphertext, event_type, delivery, text_max_bytes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET
         gateway_url = EXCLUDED.gateway_url,
         client_id = EXCLUDED.client_id,
         client_secret_ciphertext = EXCLUDED.client_secret_ciphertext,
         event_type = EXCLUDED.event_type,
         delivery = EXCLUDED.delivery,
         text_max_bytes = EXCLUDED.text_max_bytes,
         updated_at = now()
       RETURNING user_id, gateway_url, client_id, client_secret_ciphertext, event_type, delivery, text_max_bytes, updated_at`,
      [
        user.id,
        parsed.data.gatewayUrl,
        parsed.data.clientId,
        clientSecretCiphertext,
        parsed.data.eventType,
        parsed.data.delivery,
        parsed.data.textMaxBytes,
      ],
    );

    return gatewaySettingsResponseSchema.parse({settings: mapGatewaySettings(result.rows[0])});
  });

  fastify.post("/api/live/gateway-settings/test", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    const config = await getGatewayConfigForUser(user.id);
    if (!config) {
      await reply.status(400).send({error: "Gateway is not configured."});
      return;
    }

    try {
      await testGatewayConfig(config);
    } catch (error) {
      request.log.warn({err: error, userId: user.id}, "Gateway settings test failed.");
      await reply.status(502).send({
        error: error instanceof Error ? error.message : "Gateway test failed.",
      });
      return;
    }

    return {ok: true, message: "Gateway token accepted."};
  });

  fastify.post("/api/live/gateway-settings/clear", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    await db.query("DELETE FROM live_gateway_bindings WHERE user_id = $1", [user.id]);
    return gatewaySettingsResponseSchema.parse({settings: emptyGatewaySettings()});
  });

  fastify.post("/api/live/sessions", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    await purgeExpiredTranscriptEvents();

    const result = await db.query(
      `INSERT INTO live_sessions (user_id, status, title)
       VALUES ($1, 'active', $2)
       RETURNING id, user_id, status, title, started_at, stopped_at`,
      [user.id, "Live session"],
    );

    return {session: mapSession(result.rows[0])};
  });

  fastify.get("/api/live/sessions/:id", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    const {id} = paramsSchema.parse(request.params);
    const sessionResult = await db.query(
      `SELECT id, user_id, status, title, started_at, stopped_at
       FROM live_sessions
       WHERE id = $1 AND user_id = $2`,
      [id, user.id],
    );

    if (!sessionResult.rows[0]) {
      await reply.status(404).send({error: "Live session not found."});
      return;
    }

    const transcriptResult = await db.query(
      `SELECT id, session_id, sequence, type, speaker_label, text, occurred_at
       FROM live_transcript_events
       WHERE session_id = $1
       ORDER BY sequence ASC
       LIMIT 200`,
      [id],
    );

    return liveSessionDetailSchema.parse({
      session: mapSession(sessionResult.rows[0]),
      transcript: transcriptResult.rows.map(mapTranscript),
    });
  });

  fastify.get("/api/live/sessions/:id/stream", {websocket: true}, async (socket, request) => {
    if (!isAllowedSocketOrigin(request.headers.origin)) {
      socket.close(1008, "Invalid origin.");
      return;
    }

    const user = await getPasskeySessionUser(request);
    if (!user) {
      socket.close(1008, "Authentication required.");
      return;
    }

    const {id} = paramsSchema.parse(request.params);
    const sessionResult = await db.query(
      `SELECT id
       FROM live_sessions
       WHERE id = $1 AND user_id = $2 AND status = 'active'`,
      [id, user.id],
    );
    if (!sessionResult.rows[0]) {
      socket.close(1008, "Active live session not found.");
      return;
    }
    if (!env.SPEECHMATICS_API_KEY) {
      socket.close(1011, "Speechmatics API key missing.");
      return;
    }
    const releaseActiveLiveStream = acquireActiveLiveStream(user.id);
    if (!releaseActiveLiveStream) {
      socket.close(1008, "Live is already open for this account.");
      return;
    }

    const gatewayConfig = await getGatewayConfigForUser(user.id);
    const streamStartedAt = new Date().toISOString();
    const sentFingerprints = new Set<string>();
    const sentFingerprintQueue: string[] = [];
    let closing = false;
    let transcriptQueue: Promise<void> = Promise.resolve();
    let closeTimer: NodeJS.Timeout | null = null;
    let streamBufferTimer: NodeJS.Timeout | null = null;
    let streamBuffer: TranscriptSegment[] = [];
    let gatewayBufferTimer: NodeJS.Timeout | null = null;
    let gatewayBufferStartedAt: number | null = null;
    let gatewayBuffer: PersistedTranscriptSegment[] = [];
    let streamEnded = false;
    let audioSeqNo = -1;
    let speechmatics: WebSocket | null = null;
    let sessionMaxTimer: NodeJS.Timeout | null = null;

    const closeCleanly = (code = 1000, reason = "Live stream closed.") => {
      if (closing) {
        return;
      }
      closing = true;
      releaseActiveLiveStream();
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (streamBufferTimer) {
        clearTimeout(streamBufferTimer);
        streamBufferTimer = null;
      }
      if (gatewayBufferTimer) {
        clearTimeout(gatewayBufferTimer);
        gatewayBufferTimer = null;
      }
      if (sessionMaxTimer) {
        clearTimeout(sessionMaxTimer);
        sessionMaxTimer = null;
      }
      try {
        speechmatics?.close();
      } catch {
        // Already closed.
      }
      if (socket.readyState === 1) {
        socket.close(code, reason);
      }
    };

    const flushGatewayBuffer = (force = false) => {
      if (gatewayBuffer.length === 0) {
        return;
      }

      const text = joinTranscriptText(gatewayBuffer);
      const ageMs = gatewayBufferStartedAt === null ? 0 : Date.now() - gatewayBufferStartedAt;
      if (!isGatewayContextReady(text, ageMs, force)) {
        return;
      }

      if (gatewayBufferTimer) {
        clearTimeout(gatewayBufferTimer);
        gatewayBufferTimer = null;
      }

      const segments = gatewayBuffer;
      gatewayBuffer = [];
      gatewayBufferStartedAt = null;

      transcriptQueue = transcriptQueue
        .then(async () => {
          try {
            const gatewayResult = await sendStreamingTranscriptToGateway({sessionId: id, segments, gatewayConfig, log: request.log});
            if (gatewayResult?.sent) {
              socketJson(socket, {type: "transcript", text: joinTranscriptText(segments)});
            }
          } finally {
            await deletePersistedTranscriptSegments(id, segments);
          }
        })
        .catch((error: unknown) => {
          request.log.error({err: error, sessionId: id}, "Streaming transcript delivery failed.");
          socketJson(socket, {type: "error", message: "Transcript delivery failed."});
        });
    };

    const scheduleGatewayBufferFlush = () => {
      if (gatewayBufferTimer || gatewayBufferStartedAt === null) {
        return;
      }

      const ageMs = Date.now() - gatewayBufferStartedAt;
      const delayMs = Math.max(500, env.LIVE_CONTEXT_MAX_MS - ageMs);
      gatewayBufferTimer = setTimeout(() => {
        gatewayBufferTimer = null;
        flushGatewayBuffer(false);
        if (gatewayBuffer.length > 0) {
          scheduleGatewayBufferFlush();
        }
      }, delayMs);
      gatewayBufferTimer.unref();
    };

    const addGatewaySegments = (segments: PersistedTranscriptSegment[]) => {
      if (segments.length === 0) {
        return;
      }

      if (gatewayBufferStartedAt === null) {
        gatewayBufferStartedAt = Date.now();
      }
      gatewayBuffer.push(...segments);
      flushGatewayBuffer(false);
      scheduleGatewayBufferFlush();
    };

    const flushStreamBuffer = (force = false) => {
      if (streamBuffer.length === 0) {
        return;
      }

      const text = joinTranscriptText(streamBuffer);
      if (!force && !hasTranscriptText(text)) {
        return;
      }

      if (streamBufferTimer) {
        clearTimeout(streamBufferTimer);
        streamBufferTimer = null;
      }

      const segments = streamBuffer;
      streamBuffer = [];

      transcriptQueue = transcriptQueue
        .then(async () => {
          const persisted = await persistStreamingTranscript({sessionId: id, segments, provider: "speechmatics-stream"});
          addGatewaySegments(persisted);
        })
        .catch((error: unknown) => {
          request.log.error({err: error, sessionId: id}, "Streaming transcript persistence failed.");
          socketJson(socket, {type: "error", message: "Transcript persistence failed."});
        });
    };

    const drainTranscriptQueues = async () => {
      flushStreamBuffer(true);
      await transcriptQueue;
      flushGatewayBuffer(true);
      await transcriptQueue;
    };

    const scheduleStreamBufferFlush = () => {
      if (streamBufferTimer) {
        return;
      }

      streamBufferTimer = setTimeout(() => {
        streamBufferTimer = null;
        flushStreamBuffer(false);
        if (streamBuffer.length > 0) {
          scheduleStreamBufferFlush();
        }
      }, env.LIVE_STREAM_BUFFER_MAX_MS);
      streamBufferTimer.unref();
    };

    const rememberTranscriptFingerprint = (fingerprint: string): boolean => {
      if (sentFingerprints.has(fingerprint)) {
        return false;
      }
      sentFingerprints.add(fingerprint);
      sentFingerprintQueue.push(fingerprint);
      while (sentFingerprintQueue.length > SENT_FINGERPRINT_LIMIT) {
        const oldFingerprint = sentFingerprintQueue.shift();
        if (oldFingerprint) {
          sentFingerprints.delete(oldFingerprint);
        }
      }
      return true;
    };

    const handleProviderTranscript = (result: StreamingTranscriptResult | null) => {
      if (!result) {
        return;
      }

      const fingerprint = textSha256(
        `${result.segment.occurredAt}\n${result.segment.speakerLabel ?? ""}\n${result.segment.text}`,
      );
      if (!rememberTranscriptFingerprint(fingerprint)) {
        return;
      }

      streamBuffer.push(result.segment);
      scheduleStreamBufferFlush();
      if (result.speechFinal) {
        flushStreamBuffer(false);
      }
    };

    const sendJsonToSpeechmatics = (payload: Record<string, unknown>) => {
      if (speechmatics?.readyState === WebSocket.OPEN) {
        speechmatics.send(JSON.stringify(payload));
      }
    };

    const sendSpeechmaticsMedia = (chunk: Buffer) => {
      if (speechmatics?.readyState !== WebSocket.OPEN || streamEnded) {
        return;
      }
      if (speechmatics.bufferedAmount > env.SPEECHMATICS_MAX_BUFFERED_BYTES) {
        request.log.warn(
          {sessionId: id, bufferedAmount: speechmatics.bufferedAmount},
          "Dropping live audio frame because Speechmatics websocket is behind.",
        );
        return;
      }
      audioSeqNo += 1;
      speechmatics.send(chunk, {binary: true});
    };

    const forceSpeechmaticsUtteranceEnd = () => {
      sendJsonToSpeechmatics({message: "ForceEndOfUtterance"});
    };

    const endSpeechmaticsStream = () => {
      if (streamEnded) {
        return;
      }
      streamEnded = true;
      if (audioSeqNo < 0) {
        void drainTranscriptQueues().finally(() => {
          closeCleanly();
        });
        return;
      }

      sendJsonToSpeechmatics({message: "EndOfStream", last_seq_no: audioSeqNo});
      closeTimer = setTimeout(() => {
        closeTimer = null;
        void drainTranscriptQueues().finally(() => {
          closeCleanly();
        });
      }, 5000);
      closeTimer.unref();
    };

    const setupSpeechmaticsStream = async () => {
      let recognitionStarted = false;
      const connection = new WebSocket(env.SPEECHMATICS_REALTIME_URL, {
        headers: {Authorization: `Bearer ${env.SPEECHMATICS_API_KEY}`},
      });
      speechmatics = connection;

      await new Promise<void>((resolve, reject) => {
        const startupTimer = setTimeout(() => {
          reject(new Error("Speechmatics did not acknowledge recognition."));
        }, 10_000);
        startupTimer.unref();

        connection.once("open", () => {
          sendJsonToSpeechmatics({
            message: "StartRecognition",
            audio_format: {
              type: "raw",
              encoding: "pcm_s16le",
              sample_rate: 16_000,
            },
            transcription_config: {
              language: env.SPEECHMATICS_LANGUAGE,
              operating_point: env.SPEECHMATICS_OPERATING_POINT,
              max_delay: env.SPEECHMATICS_MAX_DELAY,
              max_delay_mode: "flexible",
              enable_partials: false,
              diarization: env.SPEECHMATICS_DIARIZATION,
              conversation_config: {
                end_of_utterance_silence_trigger: env.SPEECHMATICS_END_OF_UTTERANCE_SILENCE_SECONDS,
              },
            },
          });
        });

        connection.on("message", (data) => {
          const rawMessage = parseJsonMessage(data);
          if (!isRecord(rawMessage)) {
            return;
          }
          const message = rawMessage as SpeechmaticsMessage;

          if (message.message === "RecognitionStarted") {
            recognitionStarted = true;
            clearTimeout(startupTimer);
            resolve();
            return;
          }

          if (message.message === "AddTranscript") {
            for (const result of extractSpeechmaticsTranscripts(message, streamStartedAt)) {
              handleProviderTranscript(result);
            }
            return;
          }

          if (message.message === "EndOfUtterance") {
            flushStreamBuffer(false);
            return;
          }

          if (message.message === "EndOfTranscript") {
            void drainTranscriptQueues().finally(() => {
              closeCleanly();
            });
            return;
          }

          if (message.message === "Error") {
            const reason = typeof message.reason === "string" ? message.reason : "Speechmatics streaming failed.";
            request.log.error({sessionId: id, reason, speechmatics: message}, "Speechmatics streaming error.");
            clearTimeout(startupTimer);
            if (recognitionStarted) {
              socketJson(socket, {type: "error", message: "Speechmatics streaming failed."});
              closeCleanly(1011, "Speechmatics streaming failed.");
            } else {
              reject(new Error(reason));
            }
          }
        });

        connection.once("error", (error) => {
          clearTimeout(startupTimer);
          reject(error);
        });

        connection.once("close", (code, reason) => {
          clearTimeout(startupTimer);
          if (!recognitionStarted && !closing && code !== 1000) {
            reject(new Error(reason.toString() || `Speechmatics closed with ${code}.`));
            return;
          }
          if (recognitionStarted && !closing && code !== 1000) {
            socketJson(socket, {type: "error", message: "Speechmatics streaming closed."});
            closeCleanly(1011, "Speechmatics streaming closed.");
          }
        });
      });
    };

    try {
      await setupSpeechmaticsStream();
    } catch (error) {
      request.log.error({err: error, sessionId: id}, "Speechmatics streaming open failed.");
      socketJson(socket, {type: "error", message: "Speechmatics streaming did not open."});
      closeCleanly(1011, "Speechmatics streaming did not open.");
      return;
    }

    socketJson(socket, {type: "ready"});
    sessionMaxTimer = setTimeout(() => {
      socketJson(socket, {type: "error", message: "Live session reached the configured maximum duration."});
      endSpeechmaticsStream();
    }, env.LIVE_SESSION_MAX_MS);
    sessionMaxTimer.unref();

    socket.on("message", (data: unknown, isBinary: boolean) => {
      if (closing) {
        return;
      }

      if (isBinary) {
        const chunk = toSocketBuffer(data);
        if (chunk && chunk.byteLength > 0) {
          if (chunk.byteLength > MAX_AUDIO_FRAME_BYTES) {
            closeCleanly(1009, "Audio frame too large.");
            return;
          }
          sendSpeechmaticsMedia(chunk);
        }
        return;
      }

      const control = toSocketBuffer(data);
      if (control && control.byteLength > MAX_CONTROL_FRAME_BYTES) {
        closeCleanly(1009, "Control frame too large.");
        return;
      }
      const raw = control ? control.toString("utf8") : String(data);
      let message: unknown;
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (!isRecord(message)) {
        return;
      }

      if (message.type === "speech_end") {
        forceSpeechmaticsUtteranceEnd();
      }

      if (message.type === "close") {
        if (closeTimer) {
          return;
        }
        closeTimer = setTimeout(() => {
          closeTimer = null;
          endSpeechmaticsStream();
        }, 250);
        closeTimer.unref();
      }
    });

    socket.on("close", () => {
      endSpeechmaticsStream();
    });
  });

  fastify.post("/api/live/sessions/:id/stop", async (request, reply) => {
    const user = await requirePasskeySession(request, reply);
    if (!user) {
      return;
    }

    const {id} = paramsSchema.parse(request.params);
    const result = await db.query(
      `UPDATE live_sessions
       SET status = 'stopped', stopped_at = now()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id, status, title, started_at, stopped_at`,
      [id, user.id],
    );

    if (!result.rows[0]) {
      await reply.status(404).send({error: "Live session not found."});
      return;
    }

    await deleteLiveSessionTranscript(id);

    return {session: mapSession(result.rows[0])};
  });
}
