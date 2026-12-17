import type { Report } from './record.js';

export interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(keys: string[]): Promise<unknown>;
  deleteAll(): Promise<void>;
  list<T>(options: { prefix: string; end?: string; limit?: number }): Promise<Map<string, T>>;
  transaction<T>(run: (txn: Storage) => Promise<T>): Promise<T>;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

export type StoredReport = Omit<Report, 'attemptId' | 'env'> & { digest: string };

interface Attempt {
  day: string;
  sdk: string;
  source: string;
  mode: string;
  started: boolean;
  outcome: string | null;
  conflict: boolean;
}

const PAIRING_MS = 72 * 3_600_000;
const COUNTS_MS = 90 * 24 * 3_600_000;
const BATCH = 64;

const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

function contribution(attempt: Attempt): string[] {
  if (attempt.conflict) return ['conflicted'];
  const names: string[] = [];
  if (attempt.started) names.push('started');
  if (attempt.outcome !== null) names.push(attempt.outcome);
  if (attempt.started && attempt.outcome !== null) names.push('paired');
  else names.push(attempt.started ? 'start_only' : 'terminal_only');
  return names;
}

function merge(previous: Attempt, report: StoredReport): Attempt {
  const next = { ...previous };
  if (previous.sdk !== report.sdk || previous.source !== report.source || previous.mode !== report.mode) {
    next.conflict = true;
  } else if (report.event === 'launch_started') {
    next.started = true;
  } else {
    const outcome = `${report.event}:${report.target ?? report.reason}`;
    if (next.outcome !== null && next.outcome !== outcome) next.conflict = true;
    else next.outcome = outcome;
  }
  return next;
}

async function record(txn: Storage, report: StoredReport, now: number): Promise<void> {
  const key = `d:${report.digest}`;
  const previous = await txn.get<Attempt>(key);
  const empty: Attempt = {
    day: day(now),
    sdk: report.sdk,
    source: report.source,
    mode: report.mode,
    started: false,
    outcome: null,
    conflict: false,
  };
  const next = merge(previous ?? empty, report);
  if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(next)) return;

  const countsKey = `a:${next.day}:${next.sdk}:${next.source}:${next.mode}`;
  const counts = (await txn.get<Record<string, number>>(countsKey)) ?? {};
  for (const name of previous === undefined ? [] : contribution(previous)) {
    counts[name] = (counts[name] ?? 0) - 1;
    if (counts[name] === 0) delete counts[name];
  }
  for (const name of contribution(next)) counts[name] = (counts[name] ?? 0) + 1;
  await txn.put(countsKey, counts);
  await txn.put(key, next);
  if (previous === undefined) await txn.put(`e:${new Date(now + PAIRING_MS).toISOString()}:${report.digest}`, 1);
}

export class ReportStore {
  private readonly storage: Storage;

  constructor(state: { storage: Storage }) {
    this.storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'DELETE') {
      await this.storage.deleteAll();
      return new Response(null, { status: 204 });
    }
    if (request.method === 'GET') {
      const rows = await this.storage.list<Record<string, number>>({ prefix: 'a:' });
      return Response.json(Object.fromEntries([...rows].map(([key, value]) => [key.slice(2), value])));
    }
    const report = (await request.json()) as StoredReport;
    const now = Date.now();
    await this.storage.transaction(async (txn) => {
      await record(txn, report, now);
      const scheduled = await txn.getAlarm();
      if (scheduled === null || scheduled > now + PAIRING_MS) await txn.setAlarm(now + PAIRING_MS);
    });
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const expired = await this.storage.list({ prefix: 'e:', end: `e:${new Date(now).toISOString()}`, limit: BATCH });
    const doomed = [...expired.keys()];
    if (doomed.length > 0) {
      await this.storage.delete(doomed);
      await this.storage.delete(doomed.map((key) => `d:${key.slice(key.lastIndexOf(':') + 1)}`));
    }
    const old = await this.storage.list({ prefix: 'a:', end: `a:${day(now - COUNTS_MS)}`, limit: BATCH });
    if (old.size > 0) await this.storage.delete([...old.keys()]);

    if (doomed.length === BATCH || old.size === BATCH) {
      await this.storage.setAlarm(now);
      return;
    }
    const [nextExpiry] = (await this.storage.list({ prefix: 'e:', limit: 1 })).keys();
    if (nextExpiry !== undefined) {
      await this.storage.setAlarm(Date.parse(nextExpiry.slice(2, nextExpiry.lastIndexOf(':'))));
      return;
    }
    const [oldest] = (await this.storage.list({ prefix: 'a:', limit: 1 })).keys();
    if (oldest !== undefined) await this.storage.setAlarm(Date.parse(oldest.slice(2, 12)) + COUNTS_MS + 86_400_000);
  }
}
