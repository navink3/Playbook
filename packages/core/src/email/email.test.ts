/** Security review S-04: the mail sender signs in to a hosted service and requires encryption. */
import { afterEach, describe, expect, it } from 'vitest';
import {
  EMAIL_TIME_LIMITS,
  emailSettings,
  isLocalMailHost,
  smtpTransportOptions,
} from './email.js';

/** The time limits every connection to the mail server carries (review finding 7). */
const LIMITS = {
  connectionTimeout: EMAIL_TIME_LIMITS.connectionMs,
  greetingTimeout: EMAIL_TIME_LIMITS.greetingMs,
  socketTimeout: EMAIL_TIME_LIMITS.socketMs,
};

const NAMES = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_SECURE'] as const;
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of NAMES)
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
});

describe('S-04 email settings', () => {
  it('S-04: signs in with SMTP_USER and SMTP_PASSWORD and requires STARTTLS off this machine', () => {
    Object.assign(process.env, {
      SMTP_HOST: 'smtp.mail-service.example',
      SMTP_PORT: '587',
      SMTP_USER: 'hub-sender',
      SMTP_PASSWORD: 'app password',
      SMTP_SECURE: '',
    });
    expect(smtpTransportOptions(emailSettings())).toEqual({
      host: 'smtp.mail-service.example',
      port: 587,
      secure: false,
      requireTLS: true,
      ...LIMITS,
      auth: { user: 'hub-sender', pass: 'app password' },
    });
  });

  it('S-04: port 465 or SMTP_SECURE=true is encrypted from the start', () => {
    Object.assign(process.env, {
      SMTP_HOST: 'smtp.mail-service.example',
      SMTP_PORT: '465',
      SMTP_SECURE: '',
    });
    expect(smtpTransportOptions(emailSettings())).toMatchObject({ secure: true });
    Object.assign(process.env, { SMTP_PORT: '2465', SMTP_SECURE: 'true' });
    expect(smtpTransportOptions(emailSettings())).toMatchObject({ port: 2465, secure: true });
    Object.assign(process.env, { SMTP_PORT: '465', SMTP_SECURE: 'false' });
    // Encryption is then required by STARTTLS instead.
    expect(smtpTransportOptions(emailSettings())).toMatchObject({
      secure: false,
      requireTLS: true,
    });
  });

  it('S-04: Mailpit on this machine keeps working, with no sign-in and no encryption', () => {
    Object.assign(process.env, { SMTP_HOST: 'localhost', SMTP_PORT: '1025', SMTP_SECURE: '' });
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    expect(smtpTransportOptions(emailSettings())).toEqual({
      host: 'localhost',
      port: 1025,
      secure: false,
      requireTLS: false,
      ...LIMITS,
    });
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '::1', '[::1]'])
      expect(isLocalMailHost(host), host).toBe(true);
    for (const host of ['localhost.example', 'mail', '10.0.0.5'])
      expect(isLocalMailHost(host), host).toBe(false);
  });
  it('review finding 7: a mail server that does not answer fails within seconds, not minutes', () => {
    const options = smtpTransportOptions(emailSettings());
    expect(options.connectionTimeout).toBe(10_000);
    expect(options.greetingTimeout).toBe(10_000);
    expect(options.socketTimeout).toBe(20_000);
  });
});
