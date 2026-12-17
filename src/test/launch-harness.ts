import { vi } from 'vitest';
import { installFakeLocation } from './fake-location.js';
import { makeFakePopup, type FakePopup } from './fake-popup.js';
import type { CreateCheckoutResult } from '../types.js';

/** A promise the test settles by hand, to hold a `createCheckout` call open. */
export function deferred<T = CreateCheckoutResult>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface LaunchHarness {
  popup: FakePopup;
  openSpy: ReturnType<typeof vi.fn>;
  assignSpy: ReturnType<typeof vi.fn>;
  /** Puts back `window.open`, the location, real timers and every mock. */
  restore: () => void;
}

/**
 * Everything a launch touches: a fake location (so navigation is observable), a fake popup behind
 * `window.open`, fake timers, and silenced console output. Call `restore()` in `afterEach`.
 */
export function installLaunchHarness(): LaunchHarness {
  const fakeLocation = installFakeLocation();
  const originalOpen = window.open;
  const popup = makeFakePopup();
  const openSpy = vi.fn(() => popup as unknown as Window);
  window.open = openSpy as unknown as typeof window.open;
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return {
    popup,
    openSpy,
    assignSpy: fakeLocation.assignSpy,
    restore() {
      vi.useRealTimers();
      fakeLocation.restore();
      window.open = originalOpen;
      vi.restoreAllMocks();
    },
  };
}
