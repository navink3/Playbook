/**
 * The HTTP transport the runtime sends app requests through. The default uses node:http(s) with
 * a lookup that refuses non-public addresses at connection time, never follows redirects, and
 * caps the response size. Tests replace it to reach a local fake server.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { PlaybookError } from '@playbook/contracts';
import { addressRefused, isNonPublicAddress } from './address-guard.js';

export interface HttpRequest {
  url: URL;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
  /** Loopback and private addresses allowed (the built-in test app only). */
  allowLocal: boolean;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Sends one request and returns the whole response. Must not follow redirects. */
export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>;

/** Largest response body read from an app. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** A lookup for node:net that fails when any resolved address is not public. */
function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, []);
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => isNonPublicAddress(a.address)))
      return callback(Object.assign(new Error('Address refused'), { code: 'EREFUSED' }), []);
    if (options.all) return callback(null, list);
    const first = list[0]!;
    callback(null, first.address, first.family);
  });
}

/** The default transport: node:http(s), guarded lookup, no redirects, capped response size. */
export const defaultTransport: HttpTransport = (request) =>
  new Promise<HttpResponse>((resolve, reject) => {
    const client = request.url.protocol === 'http:' ? http : https;
    if (request.url.protocol === 'http:' && !request.allowLocal) return reject(addressRefused());
    const req = client.request(
      request.url,
      {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        ...(request.allowLocal ? {} : { lookup: guardedLookup as never }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy();
            reject(
              new PlaybookError('CONNECTION_FAILED', { message: 'The app sent too much data.' }),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [name, value] of Object.entries(res.headers))
            if (value !== undefined)
              headers[name] = Array.isArray(value) ? value.join(', ') : value;
          resolve({
            status: res.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', () => reject(new PlaybookError('CONNECTION_FAILED')));
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EREFUSED' ? addressRefused() : new PlaybookError('CONNECTION_FAILED')),
    );
    if (request.body !== undefined) req.write(request.body);
    req.end();
  });
