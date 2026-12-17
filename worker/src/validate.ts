import type { CancelReason, FailCode, NavigationTarget, ReportDetail, ReportEvent } from '../../src/report.js';

/** One report as the SDK sends it. The event vocabulary is imported from the SDK, so the two cannot drift apart. */
export type Report = {
  v: 1;
  attemptId: string;
  env: string;
  sdk: string;
  source: 'button' | 'api';
  mode: 'popup' | 'redirect';
} & ReportDetail;

/** Lists every member of a union; a missing or extra member is a type error. */
const allOf = <T extends string>(members: Record<T, true>): string[] => Object.keys(members);

const STRING = String.raw`"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"`;
const PAIR = new RegExp(String.raw`[ \t\r\n]*(${STRING})[ \t\r\n]*:[ \t\r\n]*(${STRING}|0|[1-9]\d*)[ \t\r\n]*(,|\}[ \t\r\n]*$)`, 'y');
const OPEN = /[ \t\r\n]*\{/y;

export function parseFlatObject(text: string): Record<string, unknown> | null {
  OPEN.lastIndex = 0;
  if (!OPEN.test(text)) return null;
  PAIR.lastIndex = OPEN.lastIndex;
  const result = new Map<string, unknown>();
  for (;;) {
    const match = PAIR.exec(text);
    if (match === null) return null;
    const key = JSON.parse(match[1]!) as string;
    if (result.has(key)) return null;
    result.set(key, JSON.parse(match[2]!));
    if (match[3] !== ',') return Object.fromEntries(result);
  }
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE_KEYS = ['v', 'attemptId', 'env', 'sdk', 'source', 'mode', 'event'];
/** The one extra field each event carries, and the values it may take. */
const DETAIL: Record<ReportEvent, { key: 'target' | 'reason'; values: string[] } | null> = {
  launch_started: null,
  navigation_requested: {
    key: 'target',
    values: allOf<NavigationTarget>({ popup: true, self: true, top: true, tab: true }),
  },
  launch_failed: {
    key: 'reason',
    values: allOf<FailCode>({
      setup: true,
      create_rejected: true,
      invalid_result: true,
      timeout: true,
      navigation_blocked: true,
      navigation_error: true,
    }),
  },
  launch_cancelled: {
    key: 'reason',
    values: allOf<CancelReason>({ loader_closed: true, explicit_cancel: true, merchant_redirect: true }),
  },
};

export function toReport(input: Record<string, unknown>): Report | null {
  const { v, attemptId, env, sdk, source, mode, event } = input;
  if (v !== 1 || typeof attemptId !== 'string' || !UUID_V4.test(attemptId)) return null;
  if (typeof env !== 'string' || typeof sdk !== 'string' || !/^[\x20-\x7e]{1,32}$/.test(sdk)) return null;
  if (source !== 'button' && source !== 'api') return null;
  if (mode !== 'popup' && mode !== 'redirect') return null;
  if (typeof event !== 'string' || !Object.hasOwn(DETAIL, event)) return null;
  const detail = DETAIL[event as ReportEvent];
  const keys = detail === null ? BASE_KEYS : [...BASE_KEYS, detail.key];
  if (Object.keys(input).length !== keys.length || !keys.every((key) => Object.hasOwn(input, key))) return null;
  if (detail !== null && !detail.values.includes(input[detail.key] as string)) return null;
  if (input.target === 'popup' && mode !== 'popup') return null;
  return input as unknown as Report;
}
