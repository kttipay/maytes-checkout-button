import { SDK_VERSION } from './version.js';
import type { InstanceState } from './state.js';
import type { CheckoutAttemptContext, LaunchSource, RenderButtonMode, Reporting } from './types.js';

export const EVENTS_URL = 'https://js.maytes.co/v1/button-events';

export interface Attempt {
  context: CheckoutAttemptContext;
  handled: boolean;
  send(event: string, extra?: Record<string, string>): void;
}

const ignore = (): void => {};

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
    send(event, extra) {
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
            event,
            ...extra,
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
  attempt.send('launch_started');
  return attempt;
}
