// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handle, type Context, type Env } from '../src/collector.js';
import { ReportStore, type Storage } from '../src/store.js';

const ORIGIN = 'https://shop.example';
const OTHER = 'https://other.example';
const URL_ = 'https://js.maytes.co/v1/button-events';
const ID = 'ba4b5667-9b4a-4eea-ac1f-bdb3d94dfbc1';
const ID2 = '11111111-2222-4333-8444-555555555555';
const HOUR = 3_600_000;

class MemoryStorage implements Storage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  failing = false;
  async get<T>(key: string) { return structuredClone(this.data.get(key)) as T | undefined; }
  async put(key: string, value: unknown) {
    if (this.failing) throw new Error('disk');
    this.data.set(key, structuredClone(value));
  }
  async delete(keys: string[]) { for (const key of keys) this.data.delete(key); }
  async deleteAll() { this.data.clear(); }
  async list<T>({ prefix, end, limit = Infinity }: { prefix: string; end?: string; limit?: number }) {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (end === undefined || k < end)).sort().slice(0, limit);
    return new Map(keys.map((k) => [k, structuredClone(this.data.get(k)) as T]));
  }
  transaction<T>(run: (txn: Storage) => Promise<T>): Promise<T> { return run(this); }
  async getAlarm() { return this.alarm; }
  async setAlarm(at: number) { this.alarm = at; }
}

let storages: Map<string, MemoryStorage>;
let allow: { source: boolean; site: boolean; global: boolean };
let env: Env;

const record = (extra: Record<string, unknown> = {}) => ({
  v: 1, attemptId: ID, env: 'sandbox', sdk: '1.3.0', source: 'button', mode: 'popup', event: 'launch_started', ...extra,
});

function post(body: unknown = record(), init: { origin?: string | null; type?: string; method?: string; url?: string; headers?: Record<string, string>; context?: Context } = {}) {
  const headers: Record<string, string> = { 'content-type': init.type ?? 'text/plain;charset=UTF-8', 'cf-connecting-ip': '203.0.113.7', ...init.headers };
  if (init.origin !== null) headers.origin = init.origin ?? ORIGIN;
  const method = init.method ?? 'POST';
  const request = new Request(init.url ?? URL_, {
    method,
    headers,
    ...(method === 'POST' ? { body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
  });
  return handle(request, env, init.context);
}

const operator = async (method = 'GET', site = 's1', token = 'secret', environment = 'sandbox') =>
  handle(new Request(URL_, { method, headers: { authorization: `Bearer ${token}`, 'x-site': site, 'x-env': environment } }), env);

const totals = async (site = 's1') => (await (await operator('GET', site)).json()) as Record<string, Record<string, number>>;
const only = async (site = 's1') => Object.values(await totals(site))[0];

beforeEach(() => {
  vi.useRealTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  storages = new Map();
  allow = { source: true, site: true, global: true };
  const limiter = (key: keyof typeof allow) => ({ limit: async () => ({ success: allow[key] }) });
  env = {
    SITES: JSON.stringify({ [ORIGIN]: { key: 's1', envs: ['sandbox'] }, [OTHER]: { key: 's2', envs: ['sandbox'] } }),
    SDK_VERSIONS: '1.3.0, 1.3.1',
    OPERATOR_TOKEN: 'secret',
    DIGEST_KEY: 'digest-key',
    SOURCE_LIMIT: limiter('source'),
    SITE_LIMIT: limiter('site'),
    GLOBAL_LIMIT: limiter('global'),
    REPORTS: {
      idFromName: (name: string) => name,
      get: (id: unknown) => {
        const name = id as string;
        if (!storages.has(name)) storages.set(name, new MemoryStorage());
        const store = new ReportStore({ storage: storages.get(name)! });
        return { fetch: (input: string, init?: RequestInit) => store.fetch(new Request(input, init)) };
      },
    },
  };
});

describe('collector requests', () => {
  it('stores a valid report and answers with an empty 204 for that origin only', async () => {
    const response = await post();
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(response.headers.get('vary')).toBe('Origin');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('refuses to store anything without a digest key', async () => {
    delete env.DIGEST_KEY;
    expect((await post()).status).toBe(503);
    expect([...storages.values()].every((s) => s.data.size === 0)).toBe(true);
  });

  it('keys the digest so the raw ID alone cannot reproduce it', async () => {
    const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const value = new TextEncoder().encode(JSON.stringify(['s1', 'sandbox', ID]));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('digest-key'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const keyed = hex(await crypto.subtle.sign('HMAC', key, value));
    const plain = hex(await crypto.subtle.digest('SHA-256', value));
    await post();
    const stored = JSON.stringify([...storages.get('s1:sandbox')!.data]);
    expect(stored).toContain(keyed);
    expect(stored).not.toContain(plain);
  });

  it('never stores the raw ID, origin or address', async () => {
    await post();
    const stored = JSON.stringify([...storages.get('s1:sandbox')!.data]);
    for (const secret of [ID, 'shop.example', '203.0.113.7']) expect(stored).not.toContain(secret);
  });

  it.each([
    ['another method', 405, () => post(undefined, { method: 'PUT' })],
    ['a preflight', 405, () => post(undefined, { method: 'OPTIONS' })],
    ['plain http', 404, () => post(undefined, { url: 'http://js.maytes.co/v1/button-events' })],
    ['a query', 404, () => post(undefined, { url: `${URL_}?a=1` })],
    ['another path', 404, () => post(undefined, { url: `${URL_}/x` })],
    ['no origin', 403, () => post(undefined, { origin: null })],
    ['a null origin', 403, () => post(undefined, { origin: 'null' })],
    ['an unknown origin', 403, () => post(undefined, { origin: 'https://evil.example' })],
    ['an environment the site lacks', 403, () => post(record({ env: 'production' }))],
    ['a JSON content type', 415, () => post(undefined, { type: 'application/json' })],
    ['a compressed body', 415, () => post(undefined, { headers: { 'content-encoding': 'gzip' } })],
    ['an oversized body', 413, () => post(record({ sdk: 'x'.repeat(600) }))],
    ['a lying length', 413, () => post(record({ sdk: 'x'.repeat(600) }), { headers: { 'content-length': '10' } })],
    ['an empty body', 400, () => post('')],
    ['invalid UTF-8', 400, () => post(new Uint8Array([0xff, 0xfe]))],
    ['an array', 400, () => post('[1]')],
    ['nested values', 400, () => post(record({ extra: {} }))],
    ['a duplicate key', 400, () => post(JSON.stringify(record()).replace('"v":1', '"v":1,"v":1'))],
    ['a duplicate key hidden by escaping', 400, () => post(JSON.stringify(record()).replace('"v":1', '"v":1,"\\u0076":1'))],
    ['trailing data', 400, () => post(`${JSON.stringify(record())}x`)],
    ['an extra field', 400, () => post(record({ url: 'x' }))],
    ['a missing field', 400, () => post(record({ sdk: undefined }))],
    ['a wrong version number', 400, () => post(record({ v: 2 }))],
    ['a non-v4 ID', 400, () => post(record({ attemptId: 'ba4b5667-9b4a-1eea-ac1f-bdb3d94dfbc1' }))],
    ['an uppercase ID', 400, () => post(record({ attemptId: ID.toUpperCase() }))],
    ['an unknown SDK version', 400, () => post(record({ sdk: '9.9.9' }))],
    ['a dev-looking version that is not a dev stamp', 400, () => post(record({ sdk: '1.3.0-dev.main' }))],
    ['an unknown event', 400, () => post(record({ event: 'paid' }))],
    ['a start with a target', 400, () => post(record({ target: 'self' }))],
    ['a popup target in redirect mode', 400, () => post(record({ mode: 'redirect', event: 'navigation_requested', target: 'popup' }))],
    ['a failure with a cancel reason', 400, () => post(record({ event: 'launch_failed', reason: 'loader_closed' }))],
    ['a navigation without a target', 400, () => post(record({ event: 'navigation_requested' }))],
  ])('rejects %s with %i and writes nothing', async (_name, status, send) => {
    expect((await send()).status).toBe(status);
    expect([...storages.values()].every((s) => s.data.size === 0)).toBe(true);
  });

  it.each(['source', 'site', 'global'] as const)('returns 429 at the %s limit without storing', async (key) => {
    allow[key] = false;
    expect((await post()).status).toBe(429);
    expect(storages.size).toBe(0);
    expect(console.warn).toHaveBeenCalled();
  });

  it.each([
    ['unknown_origin', () => post(undefined, { origin: 'https://evil.example' })],
    ['content_type', () => post(undefined, { type: 'application/json' })],
    ['too_large', () => post(record({ sdk: 'x'.repeat(600) }))],
    ['invalid', () => post('junk')],
    ['environment', () => post(record({ env: 'production' }))],
  ])('logs a %s rejection without the body or the origin', async (drop, send) => {
    await send();
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain(drop);
    for (const secret of [ID, 'evil.example', 'junk', '203.0.113.7']) expect(logged).not.toContain(secret);
  });

  it('returns 503 when the write fails', async () => {
    await post();
    storages.get('s1:sandbox')!.failing = true;
    expect((await post(record({ attemptId: ID2 }))).status).toBe(503);
  });

  it('fails closed on a broken site registry', async () => {
    env.SITES = '{';
    expect((await post()).status).toBe(403);
  });
});

describe('pairing and totals', () => {
  const navigation = record({ event: 'navigation_requested', target: 'self' });

  it('counts a start and outcome once, in either order, with duplicates', async () => {
    for (const body of [navigation, record(), record(), navigation]) await post(body);
    expect(await only()).toEqual({ started: 1, 'navigation_requested:self': 1, paired: 1 });
    await post(record({ attemptId: ID2 }));
    expect(await only()).toEqual({ started: 2, 'navigation_requested:self': 1, paired: 1, start_only: 1 });
  });

  it('groups by version, source and mode', async () => {
    await post();
    await post(record({ attemptId: ID2, sdk: '1.3.1', source: 'api', mode: 'redirect' }));
    expect(Object.keys(await totals()).map((k) => k.split(':').slice(1).join(':')).sort()).toEqual(['1.3.0:button:popup', '1.3.1:api:redirect']);
  });

  it('accepts a dev build without listing it and keeps it apart from the release', async () => {
    expect((await post(record({ sdk: '1.3.0-dev.4a2c9e1' }))).status).toBe(204);
    await post(record({ attemptId: ID2 }));
    expect(Object.keys(await totals()).map((k) => k.split(':')[1]).sort()).toEqual(['1.3.0', '1.3.0-dev.4a2c9e1']);
  });

  it.each([
    ['a different outcome', record({ event: 'launch_failed', reason: 'timeout' })],
    ['a different mode', record({ mode: 'redirect' })],
    ['a different version', record({ sdk: '1.3.1' })],
  ])('excludes an attempt with %s and counts the conflict once', async (_name, contradiction) => {
    await post();
    await post(navigation);
    await post(contradiction);
    await post(contradiction);
    await post(record());
    expect(await only()).toEqual({ conflicted: 1 });
  });

  it('serves the operator totals as JSON, uncached', async () => {
    await post();
    const response = await operator('GET', 's1');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps sites apart and removes one without touching the other', async () => {
    await post();
    await post(record(), { origin: OTHER });
    expect((await operator('DELETE', 's1')).status).toBe(204);
    expect(await totals('s1')).toEqual({});
    expect((await only('s2'))?.started).toBe(1);
  });

  it('assigns the day of first receipt across midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T23:59:59Z'));
    await post();
    vi.setSystemTime(new Date('2026-12-18T00:00:05Z'));
    await post(navigation);
    expect(Object.keys(await totals())).toEqual(['2026-12-17:1.3.0:button:popup']);
  });

  it('expires pairing data after 72 hours without reducing counts, then counts after 90 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    await post();
    const storage = storages.get('s1:sandbox')!;
    const store = new ReportStore({ storage });
    expect(storage.alarm).toBe(Date.parse('2026-12-20T10:00:00Z'));
    vi.setSystemTime(Date.parse('2026-12-20T10:00:00Z') + 1);
    await store.alarm();
    expect([...storage.data.keys()].filter((k) => !k.startsWith('a:'))).toEqual([]);
    expect((await only())?.started).toBe(1);
    vi.setSystemTime(Date.parse('2026-12-17T10:00:00Z') + 91 * 24 * HOUR);
    await store.alarm();
    expect(storage.data.size).toBe(0);
  });

  it('still expires pairing data 72 hours after a report that follows a quiet period', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    await post();
    const storage = storages.get('s1:sandbox')!;
    vi.setSystemTime(Date.parse('2026-12-20T10:00:00Z') + 1);
    await new ReportStore({ storage }).alarm();
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
    await post(record({ attemptId: ID2 }));
    expect(storage.alarm).toBe(Date.parse('2027-01-02T10:00:00Z'));
  });

  it('works through a large expiry backlog in batches', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    for (let i = 0; i < 70; i++) await post(record({ attemptId: `ba4b5667-9b4a-4eea-ac1f-${String(i).padStart(12, '0')}` }));
    const storage = storages.get('s1:sandbox')!;
    vi.setSystemTime(Date.parse('2026-12-21T10:00:00Z'));
    await new ReportStore({ storage }).alarm();
    expect(storage.alarm).toBe(Date.now());
    await new ReportStore({ storage }).alarm();
    expect([...storage.data.keys()].filter((k) => !k.startsWith('a:'))).toEqual([]);
  });
});

describe('operator access', () => {
  it.each([['a wrong token', 'nope'], ['an empty token', '']])('refuses %s', async (_name, token) => {
    expect((await operator('GET', 's1', token)).status).toBe(405);
  });

  it('is off when no token is configured', async () => {
    delete env.OPERATOR_TOKEN;
    expect((await operator('GET', 's1', 'undefined')).status).toBe(405);
  });

  it('only reads registered sites', async () => {
    expect((await operator('GET', 'nobody')).status).toBe(404);
    expect(storages.size).toBe(0);
  });
});

describe('amplitude forwarding', () => {
  let sent: Array<{ url: string; body: { api_key: string; events: Array<Record<string, unknown>> } }>;
  let pending: Promise<unknown>[];
  let context: Context;

  const enable = (extra: Record<string, unknown> = {}) => {
    env.SITES = JSON.stringify({ [ORIGIN]: { key: 's1', envs: ['sandbox'], amplitude: true, ...extra } });
    env.AMPLITUDE_API_KEY = 'amp-key';
  };
  const forwarded = async (...args: Parameters<typeof post>) => {
    const response = await post(args[0], { ...args[1], context });
    await Promise.all(pending);
    return response;
  };

  beforeEach(() => {
    sent = [];
    pending = [];
    context = { waitUntil: (work) => void pending.push(work) };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe('manual');
      sent.push({ url, body: JSON.parse(init.body as string) });
      return new Response('{}', { status: 200 });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends nothing unless the site is enrolled and a key is set', async () => {
    await forwarded();
    env.SITES = JSON.stringify({ [ORIGIN]: { key: 's1', envs: ['sandbox'], amplitude: true } });
    await forwarded();
    env.AMPLITUDE_API_KEY = 'amp-key';
    env.SITES = JSON.stringify({ [ORIGIN]: { key: 's1', envs: ['sandbox'], amplitude: false } });
    await forwarded();
    expect(sent).toEqual([]);
  });

  it('sends one event per accepted report with the digest as the device and no raw ID, origin or address', async () => {
    enable();
    expect((await forwarded()).status).toBe(204);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api2.amplitude.com/2/httpapi');
    expect(sent[0]!.body.api_key).toBe('amp-key');
    const [event] = sent[0]!.body.events;
    expect(event).toMatchObject({
      event_type: 'button_launch_started',
      event_properties: { site: 's1', env: 'sandbox', sdk: '1.3.0', source: 'button', mode: 'popup' },
    });
    expect(event!.device_id).toMatch(/^[0-9a-f]{64}$/);
    expect(event!.insert_id).toBe(`${event!.device_id}:launch_started`);
    const text = JSON.stringify(sent[0]);
    for (const secret of [ID, 'shop.example', '203.0.113.7']) expect(text).not.toContain(secret);
    for (const field of ['user_id', 'ip', 'location_lat', 'location_lng']) expect(event).not.toHaveProperty(field);
  });

  it('gives the same attempt a different device under another key', async () => {
    enable();
    await forwarded();
    env.DIGEST_KEY = 'rotated-key';
    await forwarded(record({ event: 'navigation_requested', target: 'popup' }));
    const [first, second] = sent.map((call) => call.body.events[0]!.device_id);
    expect(first).not.toBe(second);
  });

  it('names every event and carries the target or reason', async () => {
    enable();
    await forwarded(record({ event: 'navigation_requested', target: 'popup' }));
    await forwarded(record({ event: 'launch_failed', reason: 'timeout' }));
    await forwarded(record({ event: 'launch_cancelled', reason: 'loader_closed' }));
    const events = sent.map((call) => call.body.events[0]!);
    expect(events.map((event) => event.event_type)).toEqual(['button_navigation_requested', 'button_launch_failed', 'button_launch_cancelled']);
    expect(events.map((event) => event.event_properties)).toEqual([
      expect.objectContaining({ target: 'popup' }),
      expect.objectContaining({ reason: 'timeout' }),
      expect.objectContaining({ reason: 'loader_closed' }),
    ]);
  });

  it('uses the configured endpoint', async () => {
    enable();
    env.AMPLITUDE_URL = 'https://api.eu.amplitude.com/2/httpapi';
    await forwarded();
    expect(sent[0]!.url).toBe('https://api.eu.amplitude.com/2/httpapi');
  });

  it('does not forward a report that was refused or not stored', async () => {
    enable();
    await forwarded(record({ sdk: '9.9.9' }));
    await forwarded(undefined, { origin: 'https://evil.example' });
    storages.set('s1:sandbox', Object.assign(new MemoryStorage(), { failing: true }));
    expect((await forwarded()).status).toBe(503);
    expect(sent).toEqual([]);
  });

  it('still answers 204 when Amplitude refuses or cannot be reached, and logs only the site', async () => {
    enable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const failing of [async () => new Response('no', { status: 429 }), async () => { throw new Error('secret amp-key'); }]) {
      vi.stubGlobal('fetch', failing);
      expect((await forwarded()).status).toBe(204);
    }
    const logged = warn.mock.calls.map((call) => String(call[0]));
    expect(logged).toEqual([JSON.stringify({ forward: 'amplitude_failed', site: 's1', reason: '429' }), JSON.stringify({ forward: 'amplitude_failed', site: 's1', reason: 'unreachable' })]);
    expect(logged.join()).not.toContain('amp-key');
  });

  it('answers without waiting for Amplitude', async () => {
    enable();
    let release: () => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { release = () => resolve(new Response('{}')); }));
    expect((await post(record(), { context })).status).toBe(204);
    expect(pending).toHaveLength(1);
    release();
    await Promise.all(pending);
  });
});
