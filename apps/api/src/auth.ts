import {passkey} from "@better-auth/passkey";
import {betterAuth} from "better-auth";
import {APIError, createAuthMiddleware} from "better-auth/api";
import {emailOTP} from "better-auth/plugins";
import {Pool} from "pg";
import {env, isEmailInvited, normalizeEmail} from "./env.js";
import {sendOtpEmail} from "./email.js";

export const authPool = new Pool({
  connectionString: env.DATABASE_URL,
});

export const auth = betterAuth({
  appName: "Panda Live",
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: authPool,
  trustedOrigins: [env.WEB_ORIGIN, env.BETTER_AUTH_URL],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (!ctx.path.includes("email-otp")) {
        return;
      }

      const email = typeof ctx.body?.email === "string" ? normalizeEmail(ctx.body.email) : "";
      if (email && !isEmailInvited(email)) {
        throw new APIError("FORBIDDEN", {
          message: "This email has not been invited to Panda Live.",
        });
      }
    }),
  },
  plugins: [
    emailOTP({
      otpLength: 6,
      expiresIn: 300,
      allowedAttempts: 3,
      async sendVerificationOTP({email, otp, type}) {
        if (!isEmailInvited(email)) {
          return;
        }

        await sendOtpEmail({email: normalizeEmail(email), otp, type});
      },
    }),
    passkey({
      rpID: env.PASSKEY_RP_ID,
      rpName: "Panda Live",
      origin: env.PASSKEY_ORIGIN,
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "required",
      },
    }),
  ],
});
