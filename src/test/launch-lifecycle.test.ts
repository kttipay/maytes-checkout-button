import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Maytes } from '../index.js';
import { makeFakePopup, type FakePopup } from './fake-popup.js';
import { installFakeLocation } from './fake-location.js';
import { resetMaytesDomForTests } from './reset-dom.js';
import type { CreateCheckoutFn, CreateCheckoutResult, MaytesSDK } from '../types.js';

function deferred() {
  let resolve!: (v: CreateCheckoutResult) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<CreateCheckoutResult>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const EVENTS = ['opened', 'closed', 'redirected', 'failed'] as const;

describe('launch lifecycle', () => {
  let popup: FakePopup;
  let openSpy: ReturnType<typeof vi.fn>;
  let assignSpy: ReturnType<typeof vi.fn>;
  let restoreLocation: () => void;
  let originalOpen: typeof window.open;
  let events: string[];
  let details: Array<Record<string, unknown>>;
  const listeners: Array<[string, EventListener]> = [];
  const instances: MaytesSDK[] = [];

  const create = (createCheckout: CreateCheckoutFn = async () => ({ checkoutId: 'ck' })): MaytesSDK => {
    const sdk = Maytes({ createCheckout, environment: 'sandbox' });
    instances.push(sdk);
    return sdk;
  };

  const busyLog = (sdk: MaytesSDK): boolean[] => {
    const log: boolean[] = [];
    sdk.onBusyChange((busy) => log.push(busy));
    return log;
  };

  const on = (name: string, fn: () => void): void => {
    const listener = () => fn();
    document.addEventListener(`maytes:checkout-${name}`, listener);
    listeners.push([`maytes:checkout-${name}`, listener]);
  };

  const pageshow = (persisted: boolean): void => {
    const event = new Event('pageshow') as Event & { persisted: boolean };
    Object.defineProperty(event, 'persisted', { value: persisted });
    window.dispatchEvent(event);
  };

  const overlay = (): HTMLDialogElement | null => document.querySelector('[data-maytes-overlay]');
  const escape = (): void => { overlay()!.dispatchEvent(new Event('cancel', { cancelable: true })); };
  const visibility = (state: string): void => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    resetMaytesDomForTests();
    const fakeLocation = installFakeLocation();
    assignSpy = fakeLocation.assignSpy;
    restoreLocation = fakeLocation.restore;
    originalOpen = window.open;
    popup = makeFakePopup();
    openSpy = vi.fn(() => popup as unknown as Window);
    window.open = openSpy as unknown as typeof window.open;
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    events = [];
    details = [];
    for (const name of EVENTS) {
      const listener = (event: Event) => {
        events.push(name);
        details.push((event as CustomEvent).detail);
      };
      document.addEventListener(`maytes:checkout-${name}`, listener);
      listeners.push([`maytes:checkout-${name}`, listener]);
    }
  });

  afterEach(() => {
    for (const sdk of instances.splice(0)) sdk.destroy();
    for (const [type, listener] of listeners.splice(0)) document.removeEventListener(type, listener);
    Reflect.deleteProperty(document, 'visibilityState');
    vi.useRealTimers();
    restoreLocation();
    window.open = originalOpen;
    vi.restoreAllMocks();
  });

  describe('same-tab departure', () => {
    it('stays busy and ignores a second launch after requesting navigation', async () => {
      const createCheckout = vi.fn(async () => ({ checkoutId: 'ck' }));
      const sdk = create(createCheckout);
      const busy = busyLog(sdk);
      await expect(sdk.openCheckout({ mode: 'redirect' })).resolves.toEqual({ outcome: 'redirected', target: 'self' });
      await expect(sdk.openCheckout({ mode: 'redirect' })).resolves.toEqual({ outcome: 'ignored' });
      expect(createCheckout).toHaveBeenCalledOnce();
      expect(events).toEqual(['redirected']);
      expect(busy).toEqual([true]);
    });

    it('releases after 8s when the page is still visible, and removes the overlay', async () => {
      const sdk = create();
      const busy = busyLog(sdk);
      await sdk.openCheckout({ mode: 'redirect', redirectOverlay: true });
      await vi.advanceTimersByTimeAsync(7999);
      expect(busy).toEqual([true]);
      expect(overlay()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(busy).toEqual([true, false]);
      expect(overlay()).toBeNull();
      expect(events).toEqual(['redirected']);
      expect(assignSpy).toHaveBeenCalledOnce();
    });

    it('does not recover while hidden, then recovers once visible', async () => {
      const sdk = create();
      const busy = busyLog(sdk);
      await sdk.openCheckout({ mode: 'redirect' });
      visibility('hidden');
      await vi.advanceTimersByTimeAsync(60000);
      expect(busy).toEqual([true]);
      visibility('visible');
      await vi.advanceTimersByTimeAsync(8000);
      expect(busy).toEqual([true, false]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(busy).toEqual([true, false]);
    });

    it('releases on a persisted restore without the overlay and asks the shop again', async () => {
      const createCheckout = vi.fn(async () => ({ checkoutId: 'ck' }));
      const sdk = create(createCheckout);
      await sdk.openCheckout({ mode: 'redirect' });
      pageshow(true);
      await sdk.openCheckout({ mode: 'redirect' });
      expect(createCheckout).toHaveBeenCalledTimes(2);
    });

    it('ignores a stale recovery timer from an earlier departure', async () => {
      const sdk = create();
      await sdk.openCheckout({ mode: 'redirect' });
      pageshow(true);
      await vi.advanceTimersByTimeAsync(4000);
      await sdk.openCheckout({ mode: 'redirect' });
      const busy = busyLog(sdk);
      await vi.advanceTimersByTimeAsync(4000);
      expect(busy).toEqual([]);
    });
  });

  describe('listener and popup errors', () => {
    it.each([true, false])('keeps one creation and notifies others when a busy listener throws on %s', async (on_) => {
      const createCheckout = vi.fn(async () => ({ checkoutId: 'ck' }));
      const sdk = create(createCheckout);
      sdk.onBusyChange((busy) => { if (busy === on_) throw new Error('observer'); });
      const busy = busyLog(sdk);
      await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'popup' });
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(500);
      expect(createCheckout).toHaveBeenCalledOnce();
      expect(busy).toEqual([true, false]);
      expect(events).toEqual(['opened', 'closed']);
    });

    it('absorbs a rejected promise returned by a busy listener', async () => {
      const sdk = create();
      sdk.onBusyChange(async () => { throw new Error('async observer'); });
      await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'popup' });
    });

    it('redirects when window.open throws', async () => {
      openSpy.mockImplementation(() => { throw new DOMException('no', 'SecurityError'); });
      await expect(create().openCheckout()).resolves.toEqual({ outcome: 'redirected', target: 'self' });
    });

    it('redirects when the blocker hands back a popup that is already closed', async () => {
      popup.closed = true;
      await expect(create().openCheckout()).resolves.toEqual({ outcome: 'redirected', target: 'self' });
      expect(events).toEqual(['redirected']);
    });

    it('still navigates the popup when painting the loader throws', async () => {
      Object.defineProperty(popup, 'document', { get: () => { throw new Error('paint'); } });
      await expect(create().openCheckout()).resolves.toEqual({ outcome: 'popup' });
      expect(popup.location.replace).toHaveBeenCalledOnce();
    });
  });

  describe('failure reasons', () => {
    const failing = async (sdk: MaytesSDK, reason: string) => {
      await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'failed', reason });
      expect(details.at(-1)).toMatchObject({ reason });
      expect(events.filter((e) => e === 'failed')).toHaveLength(1);
    };

    it('does not blame the shop when the popup refuses navigation', async () => {
      popup.location.replace.mockImplementation(() => { throw new Error('nav'); });
      await failing(create(), 'navigation-blocked');
    });

    it('does not blame the shop when top-level navigation throws', async () => {
      assignSpy.mockImplementation(() => { throw new Error('nav'); });
      const sdk = create();
      await expect(sdk.openCheckout({ mode: 'redirect' })).resolves.toEqual({ outcome: 'failed', reason: 'navigation-blocked' });
      await sdk.openCheckout({ mode: 'redirect' });
      expect(events).toEqual(['failed', 'failed']);
    });

    it('never logs the cause or a URL', async () => {
      await create(async () => { throw new Error('secret https://x.test/?id=1'); }).openCheckout();
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('secret');
    });
  });

  describe('closing the loader early', () => {
    it('settles closed as soon as the poll sees it, even if create never settles', async () => {
      const sdk = create(() => new Promise(() => {}));
      const busy = busyLog(sdk);
      const launch = sdk.openCheckout();
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(500);
      await expect(launch).resolves.toEqual({ outcome: 'closed' });
      expect(events).toEqual(['opened', 'closed']);
      expect(busy).toEqual([true, false]);
    });

    it.each(['resolve', 'reject'] as const)('releases once when create %ss before the poll', async (how) => {
      const pending = deferred();
      const sdk = create(() => pending.promise);
      const busy = busyLog(sdk);
      const launch = sdk.openCheckout();
      popup.closed = true;
      if (how === 'resolve') pending.resolve({ checkoutId: 'ck' });
      else pending.reject(new Error('late'));
      await expect(launch).resolves.toEqual({ outcome: 'closed' });
      expect(events).toEqual(['opened', 'closed']);
      expect(busy).toEqual([true, false]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).toEqual(['opened', 'closed']);
    });

    it('leaves a retry untouched when the old create settles late', async () => {
      const first = deferred();
      const createCheckout = vi.fn<CreateCheckoutFn>().mockReturnValueOnce(first.promise).mockReturnValue(new Promise(() => {}));
      const sdk = create(createCheckout);
      void sdk.openCheckout();
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(500);
      popup = makeFakePopup();
      openSpy.mockReturnValue(popup);
      void sdk.openCheckout();
      first.resolve({ checkoutId: 'old' });
      await vi.advanceTimersByTimeAsync(0);
      expect(popup.location.replace).not.toHaveBeenCalled();
      expect(popup.close).not.toHaveBeenCalled();
      expect(events).toEqual(['opened', 'closed', 'opened']);
    });
  });

  describe('creation deadline', () => {
    it.each(['popup', 'redirect'] as const)('fails a hung %s launch after 30s and ignores the late result', async (mode) => {
      const pending = deferred();
      const sdk = create(() => pending.promise);
      const busy = busyLog(sdk);
      const launch = sdk.openCheckout({ mode, redirectOverlay: true });
      await vi.advanceTimersByTimeAsync(29999);
      expect(events).not.toContain('failed');
      await vi.advanceTimersByTimeAsync(1);
      await expect(launch).resolves.toEqual({ outcome: 'failed', reason: 'create-checkout-rejected' });
      expect(busy).toEqual([true, false]);
      expect(overlay()).toBeNull();
      if (mode === 'popup') expect(popup.close).toHaveBeenCalled();
      pending.resolve({ checkoutId: 'late' });
      await vi.advanceTimersByTimeAsync(0);
      expect(assignSpy).not.toHaveBeenCalled();
      expect(popup.location.replace).not.toHaveBeenCalled();
      expect(events.filter((e) => e === 'failed')).toHaveLength(1);
    });

    it('has no deadline after handoff', async () => {
      await create().openCheckout();
      await vi.advanceTimersByTimeAsync(60000);
      expect(events).toEqual(['opened']);
      expect(popup.close).not.toHaveBeenCalled();
    });
  });

  describe('destroy during a launch', () => {
    it('settles a pending launch as closed with no events or busy calls', async () => {
      const pending = deferred();
      const sdk = create(() => pending.promise);
      const busy = busyLog(sdk);
      const launch = sdk.openCheckout({ mode: 'redirect' });
      sdk.destroy();
      await expect(launch).resolves.toEqual({ outcome: 'closed' });
      pending.reject(new Error('late'));
      await vi.advanceTimersByTimeAsync(60000);
      expect(events).toEqual([]);
      expect(busy).toEqual([true]);
    });

    it('does not call createCheckout after destroy inside the opened listener', async () => {
      const createCheckout = vi.fn(async () => ({ checkoutId: 'ck' }));
      const sdk = create(createCheckout);
      on('opened', () => sdk.destroy());
      await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'closed' });
      await vi.advanceTimersByTimeAsync(60000);
      expect(createCheckout).not.toHaveBeenCalled();
      expect(popup.close).toHaveBeenCalledOnce();
      expect(events).toEqual(['opened']);
    });

    it('opens nothing after destroy inside the busy listener', async () => {
      const createCheckout = vi.fn(async () => ({ checkoutId: 'ck' }));
      const sdk = create(createCheckout);
      sdk.onBusyChange(() => sdk.destroy());
      await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'closed' });
      expect(openSpy).not.toHaveBeenCalled();
      expect(createCheckout).not.toHaveBeenCalled();
      expect(overlay()).toBeNull();
    });

    it('cancels the slow-network timer with the loader', async () => {
      const sdk = create(() => new Promise(() => {}));
      void sdk.openCheckout();
      sdk.destroy();
      await vi.advanceTimersByTimeAsync(9000);
      expect(popup.document.querySelector<HTMLElement>('.maytes-popup-loading__slow')!.hidden).toBe(true);
    });

    it('drops the departure guard', async () => {
      const sdk = create();
      const busy = busyLog(sdk);
      await sdk.openCheckout({ mode: 'redirect' });
      sdk.destroy();
      pageshow(true);
      await vi.advanceTimersByTimeAsync(9000);
      expect(busy).toEqual([true]);
    });
  });

  describe('Escape', () => {
    it('cancels a pending redirect so the late result never navigates', async () => {
      const pending = deferred();
      const sdk = create(() => pending.promise);
      const busy = busyLog(sdk);
      const launch = sdk.openCheckout({ mode: 'redirect', redirectOverlay: true });
      escape();
      await expect(launch).resolves.toEqual({ outcome: 'closed' });
      pending.resolve({ checkoutId: 'late' });
      await vi.advanceTimersByTimeAsync(0);
      expect(assignSpy).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(busy).toEqual([true, false]);
    });

    it('closes a pending popup and announces it once', async () => {
      const sdk = create(() => new Promise(() => {}));
      const launch = sdk.openCheckout();
      escape();
      await expect(launch).resolves.toEqual({ outcome: 'closed' });
      expect(popup.close).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(events).toEqual(['opened', 'closed']);
    });

    it('only dismisses the overlay while departing', async () => {
      const sdk = create();
      const busy = busyLog(sdk);
      await sdk.openCheckout({ mode: 'redirect', redirectOverlay: true });
      escape();
      expect(overlay()).toBeNull();
      expect(busy).toEqual([true]);
    });
  });

  describe('reentrant callbacks', () => {
    it.each(['closed', 'failed', 'redirected', 'idle'])('ignores a retry made synchronously on %s', async (at) => {
      const createCheckout = vi.fn(async () => {
        if (at === 'failed') throw new Error('no');
        return { checkoutId: 'ck' };
      });
      const sdk = create(createCheckout);
      const retries: Array<Promise<unknown>> = [];
      const mode = at === 'redirected' ? 'redirect' : 'popup';
      const retry = () => { if (retries.length === 0) retries.push(sdk.openCheckout({ mode })); };
      if (at === 'idle') sdk.onBusyChange((busy) => { if (!busy) retry(); });
      else on(at, retry);
      await sdk.openCheckout({ mode });
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(500);
      await expect(retries[0]).resolves.toEqual({ outcome: 'ignored' });
      expect(createCheckout).toHaveBeenCalledOnce();
    });
  });
});
