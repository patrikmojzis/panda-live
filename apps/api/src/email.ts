import {env} from "./env.js";

const RESEND_EMAIL_URL = "https://api.resend.com/emails";
const RESEND_TIMEOUT_MS = 10_000;

export async function sendOtpEmail(input: {email: string; otp: string; type: string}): Promise<void> {
  if (!env.RESEND_API_KEY) {
    if (env.NODE_ENV === "production") {
      throw new Error("RESEND_API_KEY is required to send OTP codes in production.");
    }
    console.info(`[auth] OTP for ${input.email}: ${input.otp}`);
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, RESEND_TIMEOUT_MS);
  timeout.unref?.();

  let response: Response;
  try {
    response = await fetch(RESEND_EMAIL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: input.email,
        subject: "Your Panda Live code",
        text: `Your Panda Live sign-in code is ${input.otp}. It expires in 5 minutes.`,
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new Error(`Resend OTP email failed: ${response.status} ${response.statusText}`);
  }
}
