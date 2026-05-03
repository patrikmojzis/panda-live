import {createHash} from "node:crypto";
import {z} from "zod";
import {db} from "./db.js";
import {env} from "./env.js";
import {decryptGatewayClientSecret} from "./secret-crypto.js";

export type GatewayDelivery = "queue" | "wake";

export type GatewayConfig = {
  url: string;
  clientId: string;
  clientSecret: string;
  eventType: string;
  delivery: GatewayDelivery;
  textMaxBytes: number;
};

type TokenCache = {
  accessToken: string;
  expiresAtMs: number;
};

export type GatewaySendResult =
  | {sent: false; reason: "not_configured" | "empty_text"}
  | {sent: true; eventId: string | null; accepted: boolean; delivery: GatewayDelivery};

const tokenSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default("Bearer"),
  expires_in: z.number().positive(),
});

const eventResponseSchema = z.object({
  ok: z.boolean(),
  eventId: z.string().nullable().optional(),
  accepted: z.boolean(),
  delivery: z.enum(["queue", "wake"]),
});

const tokenCaches = new Map<string, TokenCache>();
const tokenPromises = new Map<string, Promise<TokenCache>>();

function gatewayConfigCacheKey(config: GatewayConfig): string {
  return `${config.url}|${config.clientId}|${textSha256(config.clientSecret).slice(0, 12)}`;
}

function gatewayUrl(config: GatewayConfig, path: string): string {
  if (!config.url) {
    throw new Error("Gateway is not configured.");
  }

  return new URL(path, config.url.endsWith("/") ? config.url : `${config.url}/`).toString();
}

async function readError(response: Response): Promise<string> {
  const body = await response.text();
  return body ? `${response.status} ${response.statusText}: ${body}` : `${response.status} ${response.statusText}`;
}

async function gatewayFetch(config: GatewayConfig, path: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, env.GATEWAY_REQUEST_TIMEOUT_MS);
  timer.unref?.();

  try {
    return await fetch(gatewayUrl(config, path), {...init, signal: controller.signal});
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Gateway request timed out after ${env.GATEWAY_REQUEST_TIMEOUT_MS}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function requestToken(config: GatewayConfig): Promise<TokenCache> {
  if (!config.clientId || !config.clientSecret) {
    throw new Error("Gateway client credentials are not configured.");
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  const response = await gatewayFetch(config, "oauth/token", {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded"},
    body,
  });

  if (!response.ok) {
    throw new Error(`Gateway token request failed: ${await readError(response)}`);
  }

  const parsed = tokenSchema.parse(await response.json());
  if (parsed.token_type.toLowerCase() !== "bearer") {
    throw new Error(`Gateway returned unsupported token type: ${parsed.token_type}`);
  }

  return {
    accessToken: parsed.access_token,
    expiresAtMs: Date.now() + parsed.expires_in * 1000,
  };
}

async function getAccessToken(config: GatewayConfig): Promise<string> {
  const key = gatewayConfigCacheKey(config);
  const cached = tokenCaches.get(key);
  if (cached && cached.expiresAtMs - 30_000 > Date.now()) {
    return cached.accessToken;
  }

  let pending = tokenPromises.get(key);
  pending ??= requestToken(config).finally(() => {
    tokenPromises.delete(key);
  });
  tokenPromises.set(key, pending);
  const nextCache = await pending;
  tokenCaches.set(key, nextCache);
  return nextCache.accessToken;
}

export async function getGatewayConfigForUser(userId: string): Promise<GatewayConfig | null> {
  const result = await db.query<{
    gateway_url: string;
    client_id: string;
    client_secret_ciphertext: string;
    event_type: string;
    delivery: GatewayDelivery;
    text_max_bytes: number;
  }>(
    `SELECT gateway_url, client_id, client_secret_ciphertext, event_type, delivery, text_max_bytes
     FROM live_gateway_bindings
     WHERE user_id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (row) {
    return {
      url: row.gateway_url,
      clientId: row.client_id,
      clientSecret: decryptGatewayClientSecret(row.client_secret_ciphertext),
      eventType: row.event_type,
      delivery: row.delivery,
      textMaxBytes: row.text_max_bytes,
    };
  }

  return null;
}

export async function testGatewayConfig(config: GatewayConfig): Promise<void> {
  await getAccessToken(config);
}

export function textSha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function toIsoWithOffset(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMinutes);
  const offsetHours = String(Math.floor(absOffset / 60)).padStart(2, "0");
  const offsetRemainder = String(absOffset % 60).padStart(2, "0");
  const pad = (part: number, length = 2) => String(part).padStart(length, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${offsetHours}:${offsetRemainder}`;
}

export async function sendGatewayEvent(input: {
  config: GatewayConfig | null;
  type?: string;
  delivery?: GatewayDelivery;
  occurredAt: string;
  text: string;
  idempotencyKey: string;
}): Promise<GatewaySendResult> {
  const config = input.config;
  if (!config) {
    return {sent: false, reason: "not_configured"};
  }

  const text = input.text.trim();
  if (!text) {
    return {sent: false, reason: "empty_text"};
  }

  if (!/^[A-Za-z0-9.:_-]{1,128}$/.test(input.idempotencyKey)) {
    throw new Error("Invalid Gateway idempotency key.");
  }

  if (Buffer.byteLength(text, "utf8") > config.textMaxBytes) {
    throw new Error(`Gateway event text exceeds ${config.textMaxBytes} bytes.`);
  }

  const accessToken = await getAccessToken(config);
  const response = await gatewayFetch(config, "v1/events", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({
      type: input.type ?? config.eventType,
      delivery: input.delivery ?? config.delivery,
      occurredAt: input.occurredAt,
      text,
    }),
  });

  if (!response.ok) {
    throw new Error(`Gateway event request failed: ${await readError(response)}`);
  }

  const parsed = eventResponseSchema.parse(await response.json());
  return {
    sent: true,
    eventId: parsed.eventId ?? null,
    accepted: parsed.accepted,
    delivery: parsed.delivery,
  };
}
