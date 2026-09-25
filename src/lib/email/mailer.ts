import { createTransport } from "nodemailer";

/**
 * D-142. How the app sends email until Entra (docs/work-orders/WO-entra.md): an SMTP relay named
 * by two Railway variables, SMTP_URL (`smtp://user:pass@host:587` or `smtps://…:465`, the
 * password URL-encoded) and EMAIL_FROM (`TSI RFX <rfx@example.com>`). Any relay works: a
 * Microsoft 365 mailbox with SMTP AUTH, SendGrid, Resend or Postmark. Microsoft Graph's sendMail
 * would replace this file once the app registration exists; nothing else changes. EMAIL=off
 * stops every send whatever the setting says.
 */

/** The variables this reads; `process.env` fits it. */
export type Env = Record<string, string | undefined>;

export interface Mail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string | null;
}

export type SendResult = { ok: true; id: string | null } | { ok: false; message: string };

export interface Mailer {
  /** Both variables are set and EMAIL isn't off. Says nothing about whether the relay accepts us. */
  configured(): boolean;
  send(mail: Mail): Promise<SendResult>;
}

export function smtpMailer(env: Env = process.env): Mailer {
  const url = env.SMTP_URL?.trim();
  const from = env.EMAIL_FROM?.trim();
  const configured = () => Boolean(url && from && env.EMAIL !== "off");
  let transport: ReturnType<typeof createTransport> | null = null;
  return {
    configured,
    async send(mail) {
      if (!configured()) return { ok: false, message: "Email isn't set up on the server." };
      transport ??= createTransport(url!);
      try {
        const info = await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text, ...(mail.replyTo ? { replyTo: mail.replyTo } : {}) });
        return { ok: true, id: info.messageId ?? null };
      } catch (err) {
        // The relay's words can carry the account name; keep them to the first line.
        return { ok: false, message: String((err as Error).message ?? err).split("\n")[0].slice(0, 200) };
      }
    },
  };
}

let current: Mailer | null = null;

/** The process's mailer. Tests swap it with `setMailer`. */
export function mailer(): Mailer {
  return (current ??= smtpMailer());
}

export function setMailer(m: Mailer | null) {
  current = m;
}

/**
 * The site's own address, for the links in an email. APP_URL when set; otherwise Railway's
 * public domain, which Railway sets on every deploy.
 */
export function siteUrl(env: Env = process.env): string | null {
  const explicit = env.APP_URL?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const railway = env.RAILWAY_PUBLIC_DOMAIN?.trim();
  return railway ? `https://${railway}` : null;
}
