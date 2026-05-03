import {passkeyClient} from "@better-auth/passkey/client";
import {createAuthClient} from "better-auth/react";
import {emailOTPClient} from "better-auth/client/plugins";

export const apiBaseUrl = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export const authClient = createAuthClient({
  baseURL: apiBaseUrl,
  plugins: [emailOTPClient(), passkeyClient()],
});
