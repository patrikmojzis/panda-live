import {z} from "zod";
import {db} from "./db.js";
import {encryptGatewayClientSecret} from "./secret-crypto.js";

const argsSchema = z.object({
  userId: z.string().min(1),
  gatewayUrl: z.string().url(),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  eventType: z.string().min(1).default("meeting.transcript"),
  delivery: z.enum(["queue", "wake"]).default("wake"),
  textMaxBytes: z.coerce.number().int().positive().default(65_536),
});

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw?.startsWith("--")) {
      continue;
    }

    const key = raw.slice(2).replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${raw}.`);
    }
    args[key] = value;
    index += 1;
  }
  return args;
}

const input = argsSchema.parse(parseArgs(process.argv.slice(2)));
const encryptedSecret = encryptGatewayClientSecret(input.clientSecret);

await db.query(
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
     updated_at = now()`,
  [
    input.userId,
    input.gatewayUrl,
    input.clientId,
    encryptedSecret,
    input.eventType,
    input.delivery,
    input.textMaxBytes,
  ],
);

await db.end();
console.info(`Gateway binding saved for user ${input.userId}.`);
