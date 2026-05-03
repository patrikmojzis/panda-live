import {fileURLToPath} from "node:url";
import {config} from "dotenv";
import {z} from "zod";

config({path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true});
config({quiet: true});

const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);
const originUrl = z.string().url().transform((value) => new URL(value).origin);
const base64Key32 = z.string().refine((value) => Buffer.from(value, "base64").byteLength === 32, {
  message: "Must be 32 random bytes encoded as base64.",
});

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  WEB_ORIGIN: originUrl.default("http://localhost:5173"),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: originUrl.default("http://localhost:4000"),
  PASSKEY_RP_ID: z.string().min(1).default("localhost"),
  PASSKEY_ORIGIN: originUrl.default("http://localhost:5173"),
  PANDA_LIVE_INVITE_EMAILS: z.string().default(""),
  RESEND_API_KEY: optionalString,
  EMAIL_FROM: z.string().default("Panda Live <live@salespanda.app>"),
  SPEECHMATICS_API_KEY: optionalString,
  SPEECHMATICS_REALTIME_URL: z.string().url().default("wss://eu.rt.speechmatics.com/v2/"),
  SPEECHMATICS_LANGUAGE: z.string().min(1).default("sk"),
  SPEECHMATICS_OPERATING_POINT: z.enum(["standard", "enhanced"]).default("enhanced"),
  SPEECHMATICS_MAX_DELAY: z.coerce.number().min(0.7).max(4).default(4),
  SPEECHMATICS_DIARIZATION: z.enum(["none", "speaker"]).default("speaker"),
  SPEECHMATICS_END_OF_UTTERANCE_SILENCE_SECONDS: z.coerce.number().min(0).max(2).default(1),
  SPEECHMATICS_MAX_BUFFERED_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024),
  GATEWAY_BINDING_ENCRYPTION_KEY: base64Key32,
  LIVE_STREAM_BUFFER_MAX_MS: z.coerce.number().int().min(500).max(10_000).default(4_000),
  LIVE_CONTEXT_MIN_CHARS: z.coerce.number().int().min(1).max(10_000).default(500),
  LIVE_CONTEXT_MIN_WORDS: z.coerce.number().int().min(1).max(2_000).default(80),
  LIVE_CONTEXT_FORCE_MIN_CHARS: z.coerce.number().int().min(1).max(2_000).default(40),
  LIVE_CONTEXT_MAX_MS: z.coerce.number().int().min(5_000).max(300_000).default(45_000),
  LIVE_CONTEXT_MAX_CHARS: z.coerce.number().int().min(100).max(20_000).default(1_800),
  LIVE_SESSION_MAX_MS: z.coerce.number().int().min(60_000).max(12 * 60 * 60 * 1000).default(4 * 60 * 60 * 1000),
  LIVE_MAX_ACTIVE_STREAMS_PER_USER: z.coerce.number().int().min(1).max(5).default(1),
  LIVE_TRANSCRIPT_RETENTION_MS: z.coerce.number().int().min(60_000).max(24 * 60 * 60 * 1000).default(15 * 60 * 1000),
  GATEWAY_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
}).superRefine((value, ctx) => {
  if (value.NODE_ENV === "production" && !value.RESEND_API_KEY) {
    ctx.addIssue({
      code: "custom",
      path: ["RESEND_API_KEY"],
      message: "RESEND_API_KEY is required in production.",
    });
  }
});

export const env = envSchema.parse(process.env);

export const invitedEmails = new Set(
  env.PANDA_LIVE_INVITE_EMAILS.split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
);

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmailInvited(email: string): boolean {
  return invitedEmails.has(normalizeEmail(email));
}
