import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Maytes } from '../index.js';
import { EVENTS_URL } from '../report.js';
import { SDK_VERSION } from '../version.js';
import { crossOriginTopWindow, sameOriginTopWindow, withTop } from './framing-fakes.js';
import { deferred, installLaunchHarness, type LaunchHarness } from './launch-harness.js';
import { resetMaytesDomForTests } from './reset-dom.js';
import type { CheckoutFailedDetail, CheckoutRedirectedDetail, CreateCheckoutFn, CreateCheckoutResult, MaytesSDK, Reporting } from '../types.js';

const CLEAN = 'https://sandbox-checkout.maytes.co/?id=ck';

describe('launch in the checkout link', () => {
  let harness: LaunchHarness;
  let fetchSpy: ReturnType<typeof vi.fn>;

  const create = (createCheckout: CreateCheckoutFn, reporting: Reporting = 'attempts'): MaytesSDK =>
    Maytes({ environment: 'sandbox', reporting, createCheckout });
  const returning = (result: CreateCheckoutResult) => async () => result;
  const popupUrl = (call = 0) => harness.popup.location.replace.mock.calls[call]![0] as string;
  const launchOf = (url: string) => Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1)));
  const reports = () =>
    fetchSpy.mock.calls
      .filter(([url]) => url === EVENTS_URL)
      .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, string>);

  beforeEach(() => {
    resetMaytesDomForTests();
    fetchSpy = vi.fn(() => Promise.resolve());
    vi.stubGlobal('fetch', fetchSpy);
    harness = installLaunchHarness();
  });

  afterEach(() => {
    document.body.textContent = '';
    harness.restore();
    vi.unstubAllGlobals();
  });

  it('adds the same four values the launch reports, keeps the checkout ID and sends no extra request', async () => {
    await create(returning({ checkoutId: 'ck' })).openCheckout();
    const [report] = reports();
    expect(new URL(popupUrl()).search).toBe('?id=ck');
    expect(launchOf(popupUrl())).toEqual({
      'maytes-launch': report!.attemptId,
      sdk: SDK_VERSION,
      source: 'api',
      mode: 'popup',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['production', 'https://checkout.maytes.co/?id=ck'],
    ['staging', 'https://staging-checkout.maytes.co/?id=ck'],
  ])('adds it in %s', async (environment, clean) => {
    const sdk = Maytes({
      environment: environment as 'production',
      reporting: 'attempts',
      createCheckout: returning({ checkoutId: 'ck' }),
    });
    await sdk.openCheckout();
    expect(popupUrl().startsWith(`${clean}#maytes-launch=`)).toBe(true);
  });

  it('labels a press of a rendered button', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    create(returning({ checkoutId: 'ck' })).renderButton(container);
    container.querySelector('button')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(launchOf(popupUrl())).toMatchObject({ source: 'button', mode: 'popup' });
  });

  it('adds it to the link the API returns and keeps it out of the redirected event', async () => {
    const checkoutUrl = 'https://sandbox-checkout.maytes.co?id=ck';
    const redirected = vi.fn();
    document.addEventListener('maytes:checkout-redirected', redirected, { once: true });
    await create(returning({ checkoutId: 'ck', checkoutUrl })).openCheckout({ mode: 'redirect' });
    const opened = harness.assignSpy.mock.calls[0]![0] as string;
    expect(opened.startsWith(`${checkoutUrl}#maytes-launch=`)).toBe(true);
    expect(launchOf(opened)).toMatchObject({ mode: 'redirect' });
    expect((redirected.mock.calls[0]![0] as CustomEvent<CheckoutRedirectedDetail>).detail.url).toBe(checkoutUrl);
  });

  it.each([
    ['another environment', 'https://checkout.maytes.co/?id=ck'],
    ["the shop's own page", 'https://shop.example/pay?id=ck'],
    ['another path', 'https://sandbox-checkout.maytes.co/return?id=ck'],
    ['no checkout ID', 'https://sandbox-checkout.maytes.co/'],
    ['http', 'http://sandbox-checkout.maytes.co/?id=ck'],
    ['a longer domain', 'https://sandbox-checkout.maytes.co.example.com/?id=ck'],
    ['a user name', 'https://sandbox-checkout.maytes.co@example.com/?id=ck'],
    ['another port', 'https://sandbox-checkout.maytes.co:8443/?id=ck'],
    ['an existing # part', 'https://sandbox-checkout.maytes.co/?id=ck#step'],
    ['a space at the end', 'https://sandbox-checkout.maytes.co?id=ck '],
    ['a line break at the end', 'https://sandbox-checkout.maytes.co?id=ck\n'],
    ['a control character at the end', 'https://sandbox-checkout.maytes.co?id=ck\0'],
  ])('leaves a link with %s unchanged', async (_name, checkoutUrl) => {
    await create(returning({ checkoutId: 'ck', checkoutUrl })).openCheckout();
    expect(popupUrl()).toBe(checkoutUrl);
  });

  it.each(['off', 'shown'] as const)('adds nothing with %s', async (reporting) => {
    await create(returning({ checkoutId: 'ck' }), reporting).openCheckout();
    expect(popupUrl()).toBe(CLEAN);
  });

  it.each([
    ['turned off', ['off']],
    ['turned off and on again', ['off', 'attempts']],
  ] as const)('adds nothing when reporting is %s while the checkout is created', async (_name, modes) => {
    const checkout = deferred();
    const sdk = create(() => checkout.promise);
    const launch = sdk.openCheckout();
    for (const mode of modes) sdk.setReporting!(mode);
    checkout.resolve({ checkoutId: 'ck' });
    await launch;
    expect(popupUrl()).toBe(CLEAN);
  });

  it('gives two launches of one checkout different IDs', async () => {
    const sdk = create(returning({ checkoutId: 'ck' }));
    await sdk.openCheckout();
    harness.popup.closed = true;
    await vi.advanceTimersByTimeAsync(1000);
    harness.popup.closed = false;
    await sdk.openCheckout();
    expect(launchOf(popupUrl(0))['maytes-launch']).not.toBe(launchOf(popupUrl(1))['maytes-launch']);
  });

  it('adds it when a blocked popup falls back to this tab, with the mode the page asked for', async () => {
    harness.openSpy.mockReturnValue(null);
    await create(returning({ checkoutId: 'ck' })).openCheckout();
    expect(launchOf(harness.assignSpy.mock.calls[0]![0] as string)).toMatchObject({ mode: 'popup' });
  });

  it('adds it when an embedded page sends the top window to the checkout', async () => {
    const top = vi.fn();
    await withTop(sameOriginTopWindow(1280, top), async () => {
      await create(returning({ checkoutId: 'ck' })).openCheckout({ mode: 'redirect' });
    });
    expect(launchOf(top.mock.calls[0]![0] as string)).toHaveProperty('maytes-launch');
  });

  it('adds it when an embedded page has to open a new tab', async () => {
    const refuse = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    await withTop(crossOriginTopWindow(refuse), async () => {
      await create(returning({ checkoutId: 'ck' })).openCheckout({ mode: 'redirect' });
    });
    expect(launchOf((harness.openSpy.mock.calls[0] as unknown[])[0] as string)).toHaveProperty('maytes-launch');
  });

  it.each([
    ['attempts', undefined],
    ['shown', `refused ${CLEAN}`],
  ] as const)('keeps the launch out of the failed event when the browser refuses with %s', async (reporting, message) => {
    const failed = vi.fn();
    document.addEventListener('maytes:checkout-failed', failed, { once: true });
    harness.openSpy.mockReturnValue(null);
    const refuse = (url: string) => {
      throw new DOMException(`refused ${url}`, 'SecurityError');
    };
    await withTop(crossOriginTopWindow(refuse), async () => {
      await create(returning({ checkoutId: 'ck' }), reporting).openCheckout({ mode: 'redirect' });
    });
    const { reason, cause } = (failed.mock.calls[0]![0] as CustomEvent<CheckoutFailedDetail>).detail;
    expect(reason).toBe('navigation-blocked');
    expect((cause as Error | undefined)?.message).toBe(message);
  });
});
