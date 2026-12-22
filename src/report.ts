import { SDK_VERSION } from './version.js';
import { ignore } from './shown.js';
import { resolveBaseUrl } from './env.js';
import type { InstanceState } from './state.js';
import type { CheckoutAttemptContext, LaunchSource, RenderButtonMode, Reporting } from './types.js';

export const EVENTS_URL = 'https://js.maytes.co/v1/button-events';

/** Wire vocabulary. `worker/src/record.ts` imports these, so the SDK and the collector cannot drift apart. */
export type NavigationTarget = 'popup' | 'self' | 'top' | 'tab';
/** `setup` is reserved by the protocol; this SDK does not send it yet. */
export type FailCode =
  | 'setup'
  | 'create_rejected'
  | 'invalid_result'
  | 'timeout'
  | 'navigation_blocked'
  | 'navigation_error';
export type CancelReason = 'loader_closed' | 'explicit_cancel' | 'merchant_redirect';
export type ReportDetail =
  | { event: 'launch_started' }
  | { event: 'navigation_requested'; target: NavigationTarget }
  | { event: 'launch_failed'; reason: FailCode }
  | { event: 'launch_cancelled'; reason: CancelReason };
export type ReportEvent = ReportDetail['event'];

export interface Attempt {
  context: CheckoutAttemptContext;
  /** Set when the shop called `context.handledByShop()`: its own redirect, not a Maytes failure. */
  handled: boolean;
  send(detail: ReportDetail): void;
  /** Adds the launch to a Maytes checkout link, for the checkout page to read. Any other link comes back unchanged. */
  link(url: string): string;
}

export function reportingMode(value: unknown): Reporting {
  if (value === undefined || value === 'shown') return 'shown';
  return value === 'attempts' ? value : 'off';
}

export function startAttempt(
  state: InstanceState,
  generation: number,
  source: LaunchSource,
  mode: RenderButtonMode,
): Attempt | undefined {
  if (state.generation !== generation || state.reporting !== 'attempts') return;
  let attemptId: string;
  try {
    attemptId = crypto.randomUUID();
  } catch {
    return;
  }
  const attempt: Attempt = {
    handled: false,
    context: {
      attemptId,
      handledByShop: () => {
        attempt.handled = true;
      },
    },
    link: (url) =>
      state.generation === generation &&
      url.replace(/\/?\?[^#\0- ]*$/, '') === resolveBaseUrl(state.config.environment, state.config.baseUrl)
        ? `${url}#maytes-launch=${attemptId}&sdk=${SDK_VERSION}&source=${source}&mode=${mode}`
        : url,
    send(detail) {
      if (state.generation !== generation) return;
      try {
        void fetch(EVENTS_URL, {
          method: 'POST',
          body: JSON.stringify({
            v: 1,
            attemptId,
            env: state.config.environment,
            sdk: SDK_VERSION,
            source,
            mode,
            ...detail,
          }),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          keepalive: true,
          cache: 'no-store',
          redirect: 'error',
        }).catch(ignore);
      } catch {}
    },
  };
  attempt.send({ event: 'launch_started' });
  return attempt;
}
