import {z} from "zod";

export const liveSessionStatusSchema = z.enum(["active", "stopped", "failed"]);
export type LiveSessionStatus = z.infer<typeof liveSessionStatusSchema>;

export const liveSessionSchema = z.object({
  id: z.string().uuid(),
  userId: z.string(),
  status: liveSessionStatusSchema,
  title: z.string().nullable(),
  startedAt: z.string(),
  stoppedAt: z.string().nullable(),
});
export type LiveSession = z.infer<typeof liveSessionSchema>;

export const transcriptEventSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  type: z.enum(["transcript.segment", "system.notice"]),
  speakerLabel: z.string().nullable(),
  text: z.string(),
  occurredAt: z.string(),
});
export type TranscriptEvent = z.infer<typeof transcriptEventSchema>;

export const createLiveSessionResponseSchema = z.object({
  session: liveSessionSchema,
});
export type CreateLiveSessionResponse = z.infer<typeof createLiveSessionResponseSchema>;

export const liveSessionDetailSchema = z.object({
  session: liveSessionSchema,
  transcript: z.array(transcriptEventSchema),
});
export type LiveSessionDetail = z.infer<typeof liveSessionDetailSchema>;

export const gatewayDeliverySchema = z.enum(["queue", "wake"]);
export type GatewayDelivery = z.infer<typeof gatewayDeliverySchema>;

export const gatewayUrlSchema = z.string().url().refine(
  (value) => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  },
  {message: "Gateway URL must use HTTP or HTTPS."},
);

export const gatewaySettingsSchema = z.object({
  configured: z.boolean(),
  gatewayUrl: z.string().nullable(),
  clientId: z.string().nullable(),
  eventType: z.string().nullable(),
  delivery: gatewayDeliverySchema.nullable(),
  textMaxBytes: z.number().int().positive().nullable(),
  updatedAt: z.string().nullable(),
});
export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;

export const gatewaySettingsInputSchema = z.object({
  gatewayUrl: gatewayUrlSchema,
  clientId: z.string().min(1).max(512),
  clientSecret: z.string().min(1).max(2048).optional(),
  eventType: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/),
  delivery: gatewayDeliverySchema,
  textMaxBytes: z.number().int().min(1024).max(64 * 1024),
});
export type GatewaySettingsInput = z.infer<typeof gatewaySettingsInputSchema>;

export const gatewaySettingsResponseSchema = z.object({
  settings: gatewaySettingsSchema,
});
export type GatewaySettingsResponse = z.infer<typeof gatewaySettingsResponseSchema>;

export const gatewaySettingsTestResponseSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
});
export type GatewaySettingsTestResponse = z.infer<typeof gatewaySettingsTestResponseSchema>;
