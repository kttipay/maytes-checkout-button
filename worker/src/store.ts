import type { Report } from './validate.js';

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

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A report as handed to the store: the attempt ID is replaced by a digest and the environment picks the store. */
export type StoredReport = DistributiveOmit<Report, 'attemptId' | 'env'> & { digest: string };

/** What the store remembers about one attempt: enough to pair its reports and to un-count it when it changes. */
interface StoredAttempt {
  day: string;
  sdk: string;
  source: string;
  mode: string;
  started: boolean;
  outcome: string | null;
  conflict: boolean;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How long an attempt is remembered for pairing its reports; the privacy retention limit. */
const PAIRING_MS = 72 * HOUR_MS;
/** How long daily totals are kept. */
const COUNTS_MS = 90 * DAY_MS;
/** Rows deleted per alarm run, so one run stays small. */
const BATCH = 64;

// Storage layout. Prefix `d:` = one attempt, `e:` = its expiry marker, `a:` = a day's totals.
const attemptKey = (digest: string): string => `d:${digest}`;
const expiryKey = (at: number, digest: string): string => `e:${new Date(at).toISOString()}:${digest}`;
const expiryDigest = (key: string): string => key.slice(key.lastIndexOf(':') + 1);
const expiryTime = (key: string): number => Date.parse(key.slice(2, key.lastIndexOf(':')));
const totalsKey = (day: string, sdk: string, source: string, mode: string): string =>
  `a:${day}:${sdk}:${source}:${mode}`;
const totalsDay = (key: string): string => key.slice(2, 12);

const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

function contribution(attempt: StoredAttempt): string[] {
  if (attempt.conflict) return ['conflicted'];
  const names: string[] = [];
  if (attempt.started) names.push('started');
  if (attempt.outcome !== null) names.push(attempt.outcome);
  if (attempt.started && attempt.outcome !== null) names.push('paired');
  else names.push(attempt.started ? 'start_only' : 'terminal_only');
  return names;
}

function merge(previous: StoredAttempt, report: StoredReport): StoredAttempt {
  const next = { ...previous };
  if (previous.sdk !== report.sdk || previous.source !== report.source || previous.mode !== report.mode) {
    next.conflict = true;
  } else if (report.event === 'launch_started') {
    next.started = true;
  } else {
    const outcome = `${report.event}:${report.event === 'navigation_requested' ? report.target : report.reason}`;
    if (next.outcome !== null && next.outcome !== outcome) next.conflict = true;
    else next.outcome = outcome;
  }
  return next;
}

/** Folds one report into its attempt and moves the attempt's contribution between the day's totals. */
async function applyReport(txn: Storage, report: StoredReport, now: number): Promise<void> {
  const key = attemptKey(report.digest);
  const previous = await txn.get<StoredAttempt>(key);
  const empty: StoredAttempt = {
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

  const countsKey = totalsKey(next.day, next.sdk, next.source, next.mode);
  const counts = (await txn.get<Record<string, number>>(countsKey)) ?? {};
  for (const name of previous === undefined ? [] : contribution(previous)) {
    counts[name] = (counts[name] ?? 0) - 1;
    if (counts[name] === 0) delete counts[name];
  }
  for (const name of contribution(next)) counts[name] = (counts[name] ?? 0) + 1;
  await txn.put(countsKey, counts);
  await txn.put(key, next);
  if (previous === undefined) await txn.put(expiryKey(now + PAIRING_MS, report.digest), 1);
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
      await applyReport(txn, report, now);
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
      await this.storage.delete(doomed.map((key) => attemptKey(expiryDigest(key))));
    }
    const old = await this.storage.list({ prefix: 'a:', end: `a:${day(now - COUNTS_MS)}`, limit: BATCH });
    if (old.size > 0) await this.storage.delete([...old.keys()]);

    if (doomed.length === BATCH || old.size === BATCH) {
      await this.storage.setAlarm(now);
      return;
    }
    const [nextExpiry] = (await this.storage.list({ prefix: 'e:', limit: 1 })).keys();
    if (nextExpiry !== undefined) {
      await this.storage.setAlarm(expiryTime(nextExpiry));
      return;
    }
    const [oldest] = (await this.storage.list({ prefix: 'a:', limit: 1 })).keys();
    if (oldest !== undefined) await this.storage.setAlarm(Date.parse(totalsDay(oldest)) + COUNTS_MS + DAY_MS);
  }
}
