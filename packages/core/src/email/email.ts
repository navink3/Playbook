/**
 * Email: a small SMTP sender. Locally every message goes to Mailpit (http://localhost:8025).
 * Each message has a plain-text and an HTML body. Notifications (WP-20) reuse it.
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
}

let configured: EmailSettings | undefined;
let transport: { settings: EmailSettings; transporter: Transporter } | undefined;

/** The SMTP settings from SMTP_HOST, SMTP_PORT and EMAIL_FROM, unless configureEmail set others. */
export function emailSettings(): EmailSettings {
  if (configured) return configured;
  return {
    host: setting('SMTP_HOST', 'localhost'),
    port: Number(setting('SMTP_PORT', '1025')),
    from: setting('EMAIL_FROM', 'The Hub <no-reply@hub.local>'),
  };
}

/** Overrides the SMTP settings (tests, or a host that sets them in code). */
export function configureEmail(settings: EmailSettings): void {
  configured = settings;
  transport = undefined;
}

function transporterFor(settings: EmailSettings): Transporter {
  if (
    !transport ||
    transport.settings.host !== settings.host ||
    transport.settings.port !== settings.port
  ) {
    transport = {
      settings,
      transporter: nodemailer.createTransport({
        host: settings.host,
        port: settings.port,
        // Mailpit and most relays on 1025 or 587 upgrade with STARTTLS when they offer it.
        secure: settings.port === 465,
      }),
    };
  }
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
