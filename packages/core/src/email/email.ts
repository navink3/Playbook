/**
 * Email: a small SMTP sender. Locally every message goes to Mailpit (http://localhost:8025).
 * Each message has a plain-text and an HTML body. Notifications (WP-20) reuse it.
 *
 * A hosted mail service needs a sign-in (SMTP_USER, SMTP_PASSWORD) and encryption: SMTP_SECURE
 * for a connection encrypted from the start (port 465), and otherwise STARTTLS is required, so a
 * connection where encryption is stripped carries nothing. Only a mail server on this machine
 * (Mailpit) is used without encryption (security review S-04).
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { setting } from '../identity/environment.js';

export interface EmailMessage {
  to: string;
  subject: string;
  /** The plain-text body. Always sent, for mail programs that do not show HTML. */
  text: string;
  /** The HTML body. */
  html: string;
}

export interface EmailSettings {
  host: string;
  port: number;
  /** The sender, such as "The Hub <no-reply@hub.local>". */
  from: string;
  /** The mail service sign-in, if it needs one. */
  user?: string;
  password?: string;
  /** Encrypted from the start (usually port 465). Otherwise STARTTLS is required off this machine. */
  secure?: boolean;
}

let configured: EmailSettings | undefined;
let transport: { settings: EmailSettings; transporter: Transporter } | undefined;

/**
 * The SMTP settings from SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_SECURE and
 * EMAIL_FROM, unless configureEmail set others. SMTP_SECURE is true or false; left empty, it is
 * true for port 465 only.
 */
export function emailSettings(): EmailSettings {
  if (configured) return configured;
  const port = Number(setting('SMTP_PORT', '1025'));
  const secure = setting('SMTP_SECURE', '').trim().toLowerCase();
  const user = setting('SMTP_USER', '');
  const password = setting('SMTP_PASSWORD', '');
  return {
    host: setting('SMTP_HOST', 'localhost'),
    port,
    from: setting('EMAIL_FROM', 'The Hub <no-reply@hub.local>'),
    ...(user ? { user } : {}),
    ...(password ? { password } : {}),
    secure: secure === '' ? port === 465 : secure === 'true' || secure === '1',
  };
}

/** Whether a mail server name is this machine, where Mailpit runs without encryption. */
export function isLocalMailHost(host: string): boolean {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
}

/**
 * How long sending one email may take at each stage, in milliseconds (review after Wave 9,
 * finding 7). Email is sent while a person waits (an invitation, a password reset), and the mail
 * library's own limits are two to ten minutes; a mail server that does not answer must fail
 * within seconds instead.
 */
export const EMAIL_TIME_LIMITS = {
  /** To reach the mail server. */
  connectionMs: 10_000,
  /** For the mail server's greeting once reached. */
  greetingMs: 10_000,
  /** Of silence on the connection while sending. */
  socketMs: 20_000,
} as const;

/** The connection options given to nodemailer's SMTP transport. */
export interface SmtpOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  auth?: { user: string; pass: string };
}

/**
 * How the Hub connects to the mail server: signed in when SMTP_USER is set, encrypted from the
 * start when secure, and otherwise requiring STARTTLS unless the server is on this machine.
 */
export function smtpTransportOptions(settings: EmailSettings): SmtpOptions {
  const secure = settings.secure ?? settings.port === 465;
  return {
    host: settings.host,
    port: settings.port,
    secure,
    requireTLS: !secure && !isLocalMailHost(settings.host),
    connectionTimeout: EMAIL_TIME_LIMITS.connectionMs,
    greetingTimeout: EMAIL_TIME_LIMITS.greetingMs,
    socketTimeout: EMAIL_TIME_LIMITS.socketMs,
    ...(settings.user ? { auth: { user: settings.user, pass: settings.password ?? '' } } : {}),
  };
}

/** Overrides the SMTP settings (tests, or a host that sets them in code). */
export function configureEmail(settings: EmailSettings): void {
  configured = settings;
  transport = undefined;
}

function transporterFor(settings: EmailSettings): Transporter {
  const same =
    transport &&
    JSON.stringify(smtpTransportOptions(transport.settings)) ===
      JSON.stringify(smtpTransportOptions(settings));
  if (!transport || !same)
    transport = {
      settings,
      transporter: nodemailer.createTransport(smtpTransportOptions(settings)),
    };
  return transport.transporter;
}

/** Sends one email. Throws if the mail server refuses it. */
export async function sendEmail(message: EmailMessage): Promise<void> {
  const settings = emailSettings();
  await transporterFor(settings).sendMail({
    from: settings.from,
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

/** Escapes text for use inside an HTML email body. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * A simple, consistent email: a heading, paragraphs and an optional button. Returns both bodies.
 * Every piece of text is escaped.
 */
export function composeEmail(content: {
  heading: string;
  paragraphs: readonly string[];
  action?: { label: string; url: string };
  footer?: string;
}): { text: string; html: string } {
  const text = [
    content.heading,
    '',
    ...content.paragraphs.flatMap((p) => [p, '']),
    ...(content.action ? [`${content.action.label}: ${content.action.url}`, ''] : []),
    ...(content.footer ? [content.footer] : []),
  ].join('\n');
  const html = [
    '<!doctype html><html lang="en-GB"><body style="font-family: system-ui, sans-serif; color: #1f1d1a; line-height: 1.5;">',
    `<h1 style="font-size: 18px;">${escapeHtml(content.heading)}</h1>`,
    ...content.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    content.action
      ? `<p><a href="${escapeHtml(content.action.url)}" style="display: inline-block; padding: 8px 14px; background: #1d4ed8; color: #ffffff; border-radius: 6px; text-decoration: none;">${escapeHtml(content.action.label)}</a></p>` +
        `<p style="font-size: 13px; color: #5c5850;">Or open this link: ${escapeHtml(content.action.url)}</p>`
      : '',
    content.footer
      ? `<p style="font-size: 13px; color: #5c5850;">${escapeHtml(content.footer)}</p>`
      : '',
    '</body></html>',
  ].join('');
  return { text, html };
}
