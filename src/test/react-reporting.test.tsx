import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { MaytesProvider, useMaytes } from '../react/index.js';
import { makeFakePopup } from './fake-popup.js';
import { resetMaytesDomForTests } from './reset-dom.js';
import type { CreateCheckoutFn, Reporting } from '@maytes/checkout-button';

let api!: ReturnType<typeof useMaytes>;
function Probe() {
  api = useMaytes();
  return null;
}

describe('MaytesProvider reporting', () => {
  let originalOpen: typeof window.open;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetMaytesDomForTests();
    originalOpen = window.open;
    window.open = vi.fn(() => makeFakePopup() as unknown as Window) as unknown as typeof window.open;
    fetchSpy = vi.fn(() => Promise.resolve());
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    cleanup();
    window.open = originalOpen;
    vi.unstubAllGlobals();
  });

  it('applies a changed prop to the same instance and forwards the context', async () => {
    const createCheckout = vi.fn(async (..._args: unknown[]) => ({ checkoutId: 'ck' }));
    const tree = (reporting?: Reporting) => (
      <MaytesProvider environment="sandbox" createCheckout={createCheckout as CreateCheckoutFn} {...(reporting ? { reporting } : {})}>
        <Probe />
      </MaytesProvider>
    );
    const view = render(tree('off'));
    const first = api.openCheckout;
    view.rerender(tree('attempts'));
    expect(api.openCheckout).toBe(first);
    await act(async () => { await api.openCheckout(); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(createCheckout.mock.calls[0]).toHaveLength(1);
  });

  it('puts the launch in the checkout link', async () => {
    const popup = makeFakePopup();
    vi.mocked(window.open).mockReturnValue(popup as unknown as Window);
    render(
      <MaytesProvider environment="sandbox" reporting="attempts" createCheckout={async () => ({ checkoutId: 'ck' })}>
        <Probe />
      </MaytesProvider>,
    );
    await act(async () => { await api.openCheckout(); });
    expect(popup.location.replace).toHaveBeenCalledWith(expect.stringContaining('/?id=ck#maytes-launch='));
  });

  it('falls back to the shown default when the prop is removed, which sends no attempt reports', async () => {
    const createCheckout = vi.fn(async (..._args: unknown[]) => ({ checkoutId: 'ck' }));
    const tree = (reporting?: Reporting) => (
      <MaytesProvider environment="sandbox" createCheckout={createCheckout as CreateCheckoutFn} {...(reporting ? { reporting } : {})}>
        <Probe />
      </MaytesProvider>
    );
    const view = render(tree('attempts'));
    view.rerender(tree());
    await act(async () => { await api.openCheckout(); });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createCheckout.mock.calls[0]).toEqual([]);
  });
});
