import {
  createLiveSessionResponseSchema,
  gatewaySettingsResponseSchema,
  gatewaySettingsTestResponseSchema,
  liveSessionDetailSchema,
  type CreateLiveSessionResponse,
  type GatewaySettingsInput,
  type GatewaySettingsResponse,
  type GatewaySettingsTestResponse,
  type LiveSessionDetail,
} from "@panda-live/shared";
import {apiBaseUrl} from "./auth-client";

async function parseJson<T>(response: Response, parser: {parse(value: unknown): T}): Promise<T> {
  const json = await response.json();
  if (!response.ok) {
    throw new Error(typeof json?.error === "string" ? json.error : "Request failed.");
  }
  return parser.parse(json);
}

export async function createLiveSession(): Promise<CreateLiveSessionResponse> {
  const response = await fetch(`${apiBaseUrl}/api/live/sessions`, {
    method: "POST",
    credentials: "include",
  });
  return parseJson(response, createLiveSessionResponseSchema);
}

export async function getLiveSession(id: string): Promise<LiveSessionDetail> {
  const response = await fetch(`${apiBaseUrl}/api/live/sessions/${id}`, {
    credentials: "include",
  });
  return parseJson(response, liveSessionDetailSchema);
}

export async function stopLiveSession(id: string): Promise<void> {
  const response = await fetch(`${apiBaseUrl}/api/live/sessions/${id}/stop`, {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok) {
    const json = await response.json();
    const message = typeof json?.error === "string" ? json.error : "Could not stop Live.";
    if (response.status === 404 || message === "Active live session not found.") {
      return;
    }
    throw new Error(message);
  }
}

export async function getGatewaySettings(): Promise<GatewaySettingsResponse> {
  const response = await fetch(`${apiBaseUrl}/api/live/gateway-settings`, {
    credentials: "include",
  });
  return parseJson(response, gatewaySettingsResponseSchema);
}

export async function saveGatewaySettings(input: GatewaySettingsInput): Promise<GatewaySettingsResponse> {
  const response = await fetch(`${apiBaseUrl}/api/live/gateway-settings`, {
    method: "POST",
    credentials: "include",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(input),
  });
  return parseJson(response, gatewaySettingsResponseSchema);
}

export async function testGatewaySettings(): Promise<GatewaySettingsTestResponse> {
  const response = await fetch(`${apiBaseUrl}/api/live/gateway-settings/test`, {
    method: "POST",
    credentials: "include",
  });
  return parseJson(response, gatewaySettingsTestResponseSchema);
}

export async function clearGatewaySettings(): Promise<GatewaySettingsResponse> {
  const response = await fetch(`${apiBaseUrl}/api/live/gateway-settings/clear`, {
    method: "POST",
    credentials: "include",
  });
  return parseJson(response, gatewaySettingsResponseSchema);
}

export function liveStreamUrl(sessionId: string): string {
  const url = new URL(apiBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/api/live/sessions/${sessionId}/stream`;
  url.search = "";
  return url.toString();
}
