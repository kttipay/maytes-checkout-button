import { isDevVersion } from '../../scripts/lib/build-version.mjs';
import { sendToAmplitude, toAmplitudeEvent } from './amplitude.js';
import { parseFlatObject, toReport, type Report } from './validate.js';

interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Stub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface Env {
  SITES: string;
  SDK_VERSIONS: string;
  OPERATOR_TOKEN?: string;
  DIGEST_KEY?: string;
  AMPLITUDE_API_KEY?: string;
  AMPLITUDE_URL?: string;
  SOURCE_LIMIT: Limiter;
  SITE_LIMIT: Limiter;
  GLOBAL_LIMIT: Limiter;
  REPORTS: { idFromName(name: string): unknown; get(id: unknown): Stub };
}

interface Site {
  key: string;
  envs: string[];
  amplitude?: boolean;
}

/** The part of the Workers execution context the collector uses. */
export interface Context {
  waitUntil(work: Promise<unknown>): void;
}

const PATH = '/v1/button-events';
/** Largest accepted request body. A full report is well under this. */
const MAX_BYTES = 512;
const INTERNAL = 'https://store.invalid/';

function reply(status: number, origin?: string, body: string | null = null): Response {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  if (origin !== undefined) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return new Response(body, { status, headers });
}

function reject(status: number, drop: string, site?: string, origin?: string): Response {
  console.warn(JSON.stringify({ drop, site }));
  return reply(status, origin);
}

function sites(env: Env): Record<string, Site> {
  try {
    return JSON.parse(env.SITES) as Record<string, Site>;
  } catch {
    console.warn(JSON.stringify({ drop: 'bad_registry' }));
    return {};
  }
}

function store(env: Env, site: string, environment: string): Stub {
  return env.REPORTS.get(env.REPORTS.idFromName(`${site}:${environment}`));
}

let digestKey: { secret: string; key: Promise<CryptoKey> } | null = null;

/**
 * HMAC-SHA256 under the `DIGEST_KEY` secret. Keyed, so a party that holds a raw attempt ID (a merchant server, a log line)
 * cannot recompute the digest stored here or the device Amplitude receives.
 */
async function digest(secret: string, value: string): Promise<string> {
  if (digestKey?.secret !== secret) {
    const key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    digestKey = { secret, key };
  }
  const bytes = await crypto.subtle.sign('HMAC', await digestKey.key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sameSecret(given: string, expected: string): boolean {
  let difference = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) difference |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

async function readCapped(request: Request): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(MAX_BYTES);
  let length = 0;
  const reader = request.body?.getReader();
  if (reader === undefined) return bytes.subarray(0, 0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.byteLength > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
  return bytes.subarray(0, length);
}

function decode(bytes: Uint8Array): Report | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const parsed = parseFlatObject(text);
  return parsed === null ? null : toReport(parsed);
}

async function operate(request: Request, env: Env): Promise<Response> {
  const name = request.headers.get('x-site');
  const environment = request.headers.get('x-env') ?? '';
  const site = Object.values(sites(env)).find((entry) => entry.key === name);
  if (site === undefined || !site.envs.includes(environment)) return reply(404);
  const response = await store(env, site.key, environment).fetch(INTERNAL, { method: request.method });
  if (response.status === 204) return reply(204);
  const operated = reply(response.status, undefined, await response.text());
  operated.headers.set('Content-Type', response.headers.get('Content-Type') ?? 'text/plain');
  return operated;
}

export async function handle(request: Request, env: Env, context?: Context): Promise<Response> {
  const url = new URL(request.url);
  // Checks the raw URL for `?`: `url.search` is empty for a bare trailing `?`.
  if (url.protocol !== 'https:' || url.pathname !== PATH || request.url.includes('?')) return reply(404);

  if (request.method === 'GET' || request.method === 'DELETE') {
    const token = request.headers.get('authorization') ?? '';
    if (env.OPERATOR_TOKEN && sameSecret(token, `Bearer ${env.OPERATOR_TOKEN}`)) return operate(request, env);
  }
  if (request.method !== 'POST') return reply(405);

  const origin = request.headers.get('origin') ?? '';
  const registry = sites(env);
  const site = origin.startsWith('https://') && Object.hasOwn(registry, origin) ? registry[origin] : undefined;
  if (site === undefined) return reject(403, 'unknown_origin');

  const limits: Array<[Limiter, string]> = [
    [env.SOURCE_LIMIT, `${site.key}:${request.headers.get('cf-connecting-ip') ?? ''}`],
    [env.SITE_LIMIT, site.key],
    [env.GLOBAL_LIMIT, 'all'],
  ];
  for (const [limiter, key] of limits) {
    if (!(await limiter.limit({ key })).success) {
      return reject(429, 'throttled', site.key, origin);
    }
  }

  const type = (request.headers.get('content-type') ?? '').toLowerCase().replaceAll(' ', '');
  const encoding = request.headers.get('content-encoding') ?? 'identity';
  if ((type !== 'text/plain' && type !== 'text/plain;charset=utf-8') || encoding !== 'identity') return reject(415, 'content_type', site.key, origin);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return reject(413, 'too_large', site.key, origin);
  const bytes = await readCapped(request);
  if (bytes === null) return reject(413, 'too_large', site.key, origin);
  const report = decode(bytes);
  if (report === null) return reject(400, 'invalid', site.key, origin);
  if (!isDevVersion(report.sdk) && !env.SDK_VERSIONS.split(',').some((version) => version.trim() === report.sdk)) {
    return reject(400, 'unknown_version', site.key, origin);
  }
  if (!site.envs.includes(report.env)) return reject(403, 'environment', site.key, origin);

  if (!env.DIGEST_KEY) return reject(503, 'no_digest_key', site.key, origin);
  const { attemptId, env: environment, ...fields } = report;
  const stored = { ...fields, digest: await digest(env.DIGEST_KEY, JSON.stringify([site.key, environment, attemptId])) };
  try {
    const response = await store(env, site.key, environment).fetch(INTERNAL, {
      method: 'POST',
      body: JSON.stringify(stored),
    });
    if (response.ok) {
      if (site.amplitude === true && env.AMPLITUDE_API_KEY) {
        const event = toAmplitudeEvent(site.key, environment, stored, Date.now());
        const sent = sendToAmplitude(event, env.AMPLITUDE_API_KEY, env.AMPLITUDE_URL).then((failure) => {
          if (failure !== null) console.warn(JSON.stringify({ forward: 'amplitude_failed', site: site.key, reason: failure }));
        });
        context?.waitUntil(sent);
      }
      return reply(204, origin);
    }
  } catch {}
  return reject(503, 'write_failed', site.key, origin);
}
