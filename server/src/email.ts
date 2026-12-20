import { createRequire } from "node:module";
import { email } from "@qless/shared";

export type ResendConfig = {
  key: string;
  from: string;
  testRecipient?: string;
};

export function resendConfig(
  env: NodeJS.ProcessEnv,
  localTest = false,
): ResendConfig {
  const key = env.RESEND_API_KEY?.trim();
  const from = env.RESEND_FROM?.trim() ?? "";
  if (!key?.startsWith("re_") || key.length <= 3 || /\s/.test(key))
    throw Error(
      "Set RESEND_API_KEY in the project .env to a Resend sending key.",
    );
  const address = from.match(/^[^<>\r\n]+<([^<>]+)>$/)?.[1] ?? from;
  if (
    localTest &&
    env.NODE_ENV !== "production" &&
    address.toLowerCase() === "onboarding@resend.dev"
  ) {
    const recipient = email.safeParse(env.RESEND_TEST_RECIPIENT?.trim());
    if (!recipient.success)
      throw Error(
        "Set RESEND_TEST_RECIPIENT to your Resend account email in .env.",
      );
    return { key, from, testRecipient: recipient.data };
  }
  if (!email.safeParse(address).success || /@resend\.dev$/i.test(address))
    throw Error(
      "Set RESEND_FROM in .env to an address on your verified Resend domain.",
    );
  return { key, from };
}

interface Transport {
  verify(): Promise<boolean>;
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ accepted: string[] }>;
}

export type Mailer =
  | { provider: "resend"; config: ResendConfig }
  | { provider: "gmail"; from: string; transport: Transport };

export function gmailCredentials(env: NodeJS.ProcessEnv) {
  const user = env.GMAIL_USER?.trim() || "";
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s/g, "") || "";
  if (!email.safeParse(user).success || !/^[a-zA-Z0-9]{16}$/.test(pass))
    throw Error(
      "Set GMAIL_USER and a new 16-character GMAIL_APP_PASSWORD in .env.",
    );
  return { user, pass };
}

export async function localMailer(env: NodeJS.ProcessEnv): Promise<Mailer> {
  const provider = env.LOCAL_EMAIL_PROVIDER?.trim() || "resend";
  if (provider === "resend")
    return { provider, config: resendConfig(env, true) };
  if (provider !== "gmail")
    throw Error("Choose gmail or resend for LOCAL_EMAIL_PROVIDER.");
  const auth = gmailCredentials(env);
  let transport: Transport;
  try {
    const nodemailer = createRequire(import.meta.url)("nodemailer");
    transport = nodemailer.createTransport({
      service: "gmail",
      auth,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
    });
  } catch {
    throw Error(
      "Gmail requires Nodemailer. Run npm install from the QLess directory.",
    );
  }
  try {
    if (!(await transport.verify())) throw Error();
  } catch {
    throw Error(
      "Gmail SMTP verification failed. Check connectivity and your new app password.",
    );
  }
  return { provider, transport, from: `QLess <${auth.user}>` };
}

export async function sendEmailCode(
  mailer: Mailer,
  to: string,
  code: string,
  purpose: "register" | "recover",
): Promise<boolean> {
  const action =
    purpose === "register"
      ? "verify your email"
      : "reset your password and PIN";
  const subject =
    purpose === "register"
      ? "Verify your QLess email"
      : "Reset your QLess credentials";
  const intro = `Use this code to ${action}.`;
  const note =
    "It expires in 10 minutes. Never share this code. If you didn't request it, ignore this email.";
  const message = {
    subject,
    text: `${intro}\n\n${code}\n\n${note}`,
    html: `<div style="max-width:440px;margin:auto;padding:24px;font:16px/1.5 Arial,sans-serif;color:#181713">
      <b style="color:#cc360e;font-size:24px">QLess</b>
      <p>${intro}</p>
      <p style="font:bold 32px monospace;letter-spacing:5px">${code}</p>
      <p style="color:#54524e">${note}</p></div>`,
  };
  try {
    if (mailer.provider === "gmail") {
      const result = await mailer.transport.sendMail({
        from: mailer.from,
        to,
        ...message,
      });
      return result.accepted.includes(to);
    }
    const { config } = mailer;
    if (config.testRecipient && config.testRecipient !== to) return false;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: "Bearer " + config.key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: config.from, to: [to], ...message }),
    });
    if (!response.ok) {
      console.warn("Resend rejected verification email", response.status);
      return false;
    }
    const receipt = (await response.json()) as { id?: unknown };
    return typeof receipt?.id === "string" && receipt.id.trim().length > 0;
  } catch {
    return false;
  }
}
