import {createCipheriv, createDecipheriv, randomBytes} from "node:crypto";
import {env} from "./env.js";

const ALGORITHM = "aes-256-gcm";
const FORMAT_VERSION = "v1";

function encryptionKey(): Buffer {
  const key = Buffer.from(env.GATEWAY_BINDING_ENCRYPTION_KEY, "base64");
  if (key.byteLength !== 32) {
    throw new Error("GATEWAY_BINDING_ENCRYPTION_KEY must be 32 random bytes encoded as base64.");
  }
  return key;
}

export function encryptGatewayClientSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT_VERSION, iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptGatewayClientSecret(encrypted: string): string {
  const [version, iv, tag, ciphertext] = encrypted.split(":");
  if (version !== FORMAT_VERSION || !iv || !tag || !ciphertext) {
    throw new Error("Unsupported encrypted Gateway client secret format.");
  }

  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
