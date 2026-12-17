import { reportingMode } from './report.js';
import type { MaytesOptions, MaytesInternalOptions, Reporting } from './types.js';

export interface InstanceState {
  config: MaytesOptions & MaytesInternalOptions;
  busy: boolean;
  busyViews: Set<(busy: boolean) => void>;
  instanceId: string;
  overlayEl: HTMLDialogElement | null;
  overlayDetach: (() => void) | null;
  restoreDetach: (() => void) | null;
  popupWindow: Window | null;
  /**
   * The pending launch's cancel function, doubling as its token. `null` when idle or once the
   * launch has handed off; `ignore` while `release()` runs listeners (see launch.ts). `busy` can
   * stay true after handoff, until the page leaves or the recovery check releases it.
   */
  end: ((explicit?: boolean) => void) | null;
  reporting: Reporting;
  generation: number;
  watchers: Set<() => void>;
  popupName: string;
  popupPollHandle: ReturnType<typeof setInterval> | null;
  destroyed: boolean;
  teardowns: Set<() => void>;
}

function randomSuffix(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID();
    } catch {
      return randomSuffix();
    }
  }
  return randomSuffix();
}

export function createInstanceState(
  options: MaytesOptions,
  internal: MaytesInternalOptions | undefined,
): InstanceState {
  const config: MaytesOptions & MaytesInternalOptions = {
    createCheckout: options.createCheckout,
    environment: options.environment,
  };
  if (internal?.baseUrl !== undefined) config.baseUrl = internal.baseUrl;
  if (internal?.cspNonce !== undefined) config.cspNonce = internal.cspNonce;
  return {
    config,
    busy: false,
    busyViews: new Set(),
    instanceId: randomId(),
    overlayEl: null,
    overlayDetach: null,
    restoreDetach: null,
    popupWindow: null,
    end: null,
    reporting: reportingMode(options.reporting),
    generation: 0,
    watchers: new Set(),
    popupName: `maytes-checkout-${randomId()}`,
    popupPollHandle: null,
    destroyed: false,
    teardowns: new Set(),
  };
}
