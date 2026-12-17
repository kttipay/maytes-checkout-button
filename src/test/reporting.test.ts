import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Maytes } from '../index.js';
import { SDK_VERSION } from '../version.js';
import { SHOWN_PATHS_KEY } from '../shown.js';
import { makeFakePopup, type FakePopup } from './fake-popup.js';
import { installLaunchHarness } from './launch-harness.js';
import { resetMaytesDomForTests } from './reset-dom.js';
import type { CheckoutAttemptContext, CreateCheckoutFn, MaytesSDK, Reporting } from '../types.js';

const URL_ = 'https://js.maytes.co/v1/button-events';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class Observer {
  static live = new Set<Observer>();
  observe() { Observer.live.add(this); }
  disconnect() { Observer.live.delete(this); }
}

describe('reporting', () => {
  let popup: FakePopup;
  let openSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let restoreHarness: () => void;
  const instances: MaytesSDK[] = [];

  const create = (reporting?: unknown, createCheckout: CreateCheckoutFn = async () => ({ checkoutId: 'ck' })): MaytesSDK => {
    const sdk = Maytes({
      createCheckout,
      environment: 'sandbox',
      ...(reporting === undefined ? {} : { reporting: reporting as Reporting }),
    });
    instances.push(sdk);
    return sdk;
  };

  const sent = (): Array<Record<string, unknown>> =>
    fetchSpy.mock.calls.filter(([url]) => url === URL_).map(([, init]) => JSON.parse((init as RequestInit).body as string));

  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    resetMaytesDomForTests();
    delete (window as unknown as Record<string, unknown>)[SHOWN_PATHS_KEY];
    Observer.live.clear();
    vi.stubGlobal('IntersectionObserver', Observer);
    fetchSpy = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchSpy);
    ({ popup, openSpy, restore: restoreHarness } = installLaunchHarness());
  });

  afterEach(() => {
    for (const sdk of instances.splice(0)) sdk.destroy();
    document.body.textContent = '';
    restoreHarness();
    vi.unstubAllGlobals();
  });

  it.each([undefined, 'shown', 'off', 'yes', null, 1])('sends no attempt report and passes no argument with %s', async (mode) => {
    const createCheckout = vi.fn(async (..._args: unknown[]) => ({ checkoutId: 'ck' }));
    await create(mode, createCheckout).openCheckout();
    expect(sent()).toEqual([]);
    expect(createCheckout.mock.calls[0]).toEqual([]);
  });

  it('sends a start and a popup navigation with one ID and exact fields', async () => {
    let context: CheckoutAttemptContext | undefined;
    await create('attempts', async (given) => { context = given; return { checkoutId: 'secret-checkout' }; }).openCheckout();
    const base = { v: 1, attemptId: context!.attemptId, env: 'sandbox', sdk: SDK_VERSION, source: 'api', mode: 'popup' };
    expect(context!.attemptId).toMatch(UUID);
    expect(sent()).toEqual([
      { ...base, event: 'launch_started' },
      { ...base, event: 'navigation_requested', target: 'popup' },
    ]);
    expect(fetchSpy.mock.calls[0]![1]).toEqual({
      method: 'POST',
      body: expect.any(String),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      cache: 'no-store',
      redirect: 'error',
    });
  });

  it('reserves the popup before the first request and reports before create', async () => {
    const order: string[] = [];
    openSpy.mockImplementation(() => { order.push('open'); return popup; });
    fetchSpy.mockImplementation(() => { order.push('send'); return Promise.resolve(); });
    await create('attempts', async () => { order.push('create'); return { checkoutId: 'ck' }; }).openCheckout();
    expect(order).toEqual(['open', 'send', 'create', 'send']);
  });

  it('gives each accepted launch a new ID and ignored ones none', async () => {
    const sdk = create('attempts');
    void sdk.openCheckout();
    void sdk.openCheckout();
    await settle();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    popup = makeFakePopup();
    openSpy.mockReturnValue(popup);
    await sdk.openCheckout();
    const ids = sent().map((r) => r.attemptId);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(2);
  });

  it('labels rendered button launches', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    create('attempts').renderButton(container, { mode: 'redirect' });
    container.querySelector('button')!.click();
    await settle();
    expect(sent().map((r) => [r.source, r.mode, r.target])).toEqual([['button', 'redirect', undefined], ['button', 'redirect', 'self']]);
  });

  it.each([
    ['create_rejected', async () => { throw new Error('private'); }],
    ['invalid_result', async () => ({ checkoutId: '' })],
  ])('reports %s', async (reason, createCheckout) => {
    await create('attempts', createCheckout).openCheckout();
    expect(sent()[1]).toMatchObject({ event: 'launch_failed', reason });
    expect(JSON.stringify(sent())).not.toContain('private');
  });

  it('reports a timeout', async () => {
    const sdk = create('attempts', () => new Promise(() => {}));
    void sdk.openCheckout();
    await vi.advanceTimersByTimeAsync(30000);
    expect(sent()[1]).toMatchObject({ event: 'launch_failed', reason: 'timeout' });
  });

  it('separates a refused navigation from a navigation error', async () => {
    popup.location.replace.mockImplementation(() => { throw new Error('nav'); });
    await create('attempts').openCheckout();
    expect(sent()[1]).toMatchObject({ event: 'launch_failed', reason: 'navigation_error' });
  });

  it('reports a closed loader and an Escape differently', async () => {
    const hung = () => new Promise<never>(() => {});
    void create('attempts', hung).openCheckout();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);
    void create('attempts', hung).openCheckout({ mode: 'redirect', redirectOverlay: true });
    document.querySelector('[data-maytes-overlay]')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(sent().filter((r) => r.event === 'launch_cancelled').map((r) => r.reason)).toEqual(['loader_closed', 'explicit_cancel']);
  });

  it('records a shop redirect as cancelled and leaves the result failed', async () => {
    const sdk = create('attempts', async (context) => { context!.handledByShop(); throw new Error('handled'); });
    await expect(sdk.openCheckout({ mode: 'redirect' })).resolves.toMatchObject({ outcome: 'failed' });
    expect(sent()[1]).toMatchObject({ event: 'launch_cancelled', reason: 'merchant_redirect' });
  });

  it('still reports a stalled create as a timeout when the shop marked the launch', async () => {
    const sdk = create('attempts', async (context) => { context!.handledByShop(); return new Promise<never>(() => {}); });
    const result = sdk.openCheckout({ mode: 'redirect' });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toMatchObject({ outcome: 'failed' });
    expect(sent()[1]).toMatchObject({ event: 'launch_failed', reason: 'timeout' });
  });

  it('keeps every report under the collector body cap', async () => {
    await create('attempts').openCheckout();
    await create('attempts', async () => { throw new Error('no'); }).openCheckout({ mode: 'redirect' });
    const bodies = fetchSpy.mock.calls.filter(([url]) => url === URL_).map(([, init]) => (init as RequestInit).body as string);
    expect(bodies).toHaveLength(4);
    // worker/src/collector.ts MAX_BYTES
    for (const body of bodies) expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(512);
  });

  it('ignores the shop marker when the create succeeds', async () => {
    await create('attempts', async (context) => { context!.handledByShop(); return { checkoutId: 'ck' }; }).openCheckout();
    expect(sent()[1]).toMatchObject({ event: 'navigation_requested' });
  });

  it.each([
    ['is missing', () => vi.stubGlobal('crypto', {})],
    ['throws', () => vi.stubGlobal('crypto', { randomUUID: () => { throw new Error('no'); } })],
  ])('passes no argument and sends nothing when secure randomness %s', async (_name, stub) => {
    const createCheckout = vi.fn(async (..._args: unknown[]) => ({ checkoutId: 'ck' }));
    const sdk = create('attempts', createCheckout);
    stub();
    await expect(sdk.openCheckout()).resolves.toEqual({ outcome: 'popup' });
    expect(createCheckout.mock.calls[0]).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it.each([
    ['throws', () => { throw new Error('blocked'); }],
    ['rejects', () => Promise.reject(new Error('offline'))],
    ['stalls', () => new Promise(() => {})],
  ])('checks out when the collector %s', async (_name, impl) => {
    fetchSpy.mockImplementation(impl as () => Promise<unknown>);
    const createCheckout = vi.fn(async (context?: CheckoutAttemptContext) => ({ checkoutId: context ? 'ck' : '' }));
    await expect(create('attempts', createCheckout).openCheckout()).resolves.toEqual({ outcome: 'popup' });
  });

  it('checks out without fetch', async () => {
    vi.stubGlobal('fetch', undefined);
    await expect(create('attempts').openCheckout()).resolves.toEqual({ outcome: 'popup' });
  });

  it.each([
    ['revoked', (sdk: MaytesSDK) => sdk.setReporting!('off')],
    ['revoked and granted again', (sdk: MaytesSDK) => { sdk.setReporting!('off'); sdk.setReporting!('attempts'); }],
    ['destroyed', (sdk: MaytesSDK) => sdk.destroy()],
  ])('sends nothing more for a launch once %s', async (_name, change) => {
    let resolve!: (v: { checkoutId: string }) => void;
    const sdk = create('attempts', () => new Promise((r) => { resolve = r; }));
    void sdk.openCheckout();
    change(sdk);
    resolve({ checkoutId: 'ck' });
    await settle();
    expect(sent().map((r) => r.event)).toEqual(['launch_started']);
  });

  it('does not report a launch that was accepted before the grant', async () => {
    const sdk = create('off');
    document.addEventListener('maytes:checkout-opened', () => sdk.setReporting!('attempts'), { once: true });
    await sdk.openCheckout();
    expect(sent()).toEqual([]);
  });

  it('treats a setter value it does not know as off', async () => {
    const sdk = create('attempts');
    sdk.setReporting!(undefined as unknown as Reporting);
    await sdk.openCheckout();
    expect(sent()).toEqual([]);
  });

  it('observes buttons only while reporting is on', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const sdk = create('off');
    const cleanup = sdk.renderButton(container);
    expect(Observer.live.size).toBe(0);
    sdk.setReporting!('shown');
    expect(Observer.live.size).toBe(1);
    sdk.setReporting!('attempts');
    expect(Observer.live.size).toBe(1);
    sdk.setReporting!('off');
    expect(Observer.live.size).toBe(0);
    sdk.setReporting!('shown');
    cleanup();
    expect(Observer.live.size).toBe(0);
    sdk.setReporting!('off');
    sdk.setReporting!('shown');
    expect(Observer.live.size).toBe(0);
  });
});
