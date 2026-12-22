import { buildMaytesLogo } from './branding.js';
import { foundation } from './foundation/brand.generated.js';
import { MaytesError, MaytesErrorCode } from './errors.js';
import { isSecurityError, navigateTopLevel, viewportWidth } from './framing.js';
import { hideOverlay, showOverlay } from './overlay.js';
import { buildCheckoutUrl, isHttpUrl } from './redirect.js';
import { startAttempt, type Attempt, type FailCode } from './report.js';
import { ignore } from './shown.js';
import { POPUP_LOADING_CSS } from './styles.js';
import type { InstanceState } from './state.js';
import type {
  CheckoutEventDetail,
  CheckoutFailedDetail,
  CheckoutFailedReason,
  CheckoutRedirectedDetail,
  LaunchSource,
  OpenCheckoutResult,
  RenderButtonMode,
} from './types.js';

const POPUP_WIDTH = 500;
const POPUP_HEIGHT = 800;
const POPUP_POLL_INTERVAL_MS = 500;
const MOBILE_MAX_WIDTH = 600;
const SLOW_NETWORK_DELAY_MS = 8000;
const CREATE_DEADLINE_MS = 30000;
const RECOVERY_DELAY_MS = 8000;

function isValidCheckoutResult(value: unknown): value is { checkoutId: string; checkoutUrl?: string } {
  if (typeof value !== 'object' || value === null) return false;
  const obj = value as { checkoutId?: unknown; checkoutUrl?: unknown };
  if (typeof obj.checkoutId !== 'string' || obj.checkoutId.trim().length === 0) return false;
  if (obj.checkoutUrl !== undefined) {
    if (typeof obj.checkoutUrl !== 'string' || obj.checkoutUrl.trim().length === 0) return false;
    if (!isHttpUrl(obj.checkoutUrl)) return false;
  }
  return true;
}

export function closePopupWindow(popup: Window | null): void {
  if (popup === null) return;
  try {
    if (!popup.closed) popup.close();
  } catch (err) {
    if (!isSecurityError(err)) throw err;
  }
}

function popupFeatures(): string {
  const screenWidth = window.screen?.width ?? POPUP_WIDTH;
  const screenHeight = window.screen?.height ?? POPUP_HEIGHT;
  const left = Math.max(0, Math.round((screenWidth - POPUP_WIDTH) / 2));
  const top = Math.max(0, Math.round((screenHeight - POPUP_HEIGHT) / 2));
  return `popup=yes,width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top},resizable=yes,scrollbars=yes`;
}

export function stopPopupPoll(state: InstanceState): void {
  if (state.popupPollHandle !== null) {
    clearInterval(state.popupPollHandle);
    state.popupPollHandle = null;
  }
}

function startPopupPoll(state: InstanceState, onClose: () => void): void {
  stopPopupPoll(state);
  state.popupPollHandle = setInterval(() => {
    const popup = state.popupWindow;
    if (popup === null || popup.closed) {
      stopPopupPoll(state);
      state.popupWindow = null;
      onClose();
    }
  }, POPUP_POLL_INTERVAL_MS);
}

function removePopupChildren(doc: Document): void {
  while (doc.body.firstChild !== null) doc.body.removeChild(doc.body.firstChild);
}

function paintPopupLoadingScreen(popup: Window, cspNonce: string | undefined): void {
  const doc = popup.document as Document | null;
  if (doc === null || doc.head === null || doc.body === null) return;
  doc.title = 'Maytes checkout';
  doc.documentElement.lang = 'en';
  const style = doc.createElement('style');
  if (cspNonce !== undefined && cspNonce !== '') style.setAttribute('nonce', cspNonce);
  style.textContent = POPUP_LOADING_CSS;
  doc.head.appendChild(style);

  doc.body.classList.add('maytes-popup-loading');
  removePopupChildren(doc);

  const content = doc.createElement('main');
  content.className = 'maytes-popup-loading__content';
  content.setAttribute('role', 'status');
  content.setAttribute('aria-live', 'polite');

  const logo = buildMaytesLogo('2.75rem', foundation.text.primaryInverse);
  logo.setAttribute('class', 'maytes-popup-loading__logo');
  logo.setAttribute('aria-hidden', 'true');
  content.appendChild(logo);

  const spinner = doc.createElement('div');
  spinner.className = 'maytes-popup-loading__spinner';
  spinner.setAttribute('aria-hidden', 'true');
  content.appendChild(spinner);

  const text = doc.createElement('p');
  text.className = 'maytes-popup-loading__text';
  text.textContent = 'Completing checkout with Maytes…';
  content.appendChild(text);

  const slow = doc.createElement('p');
  slow.className = 'maytes-popup-loading__slow';
  slow.hidden = true;
  slow.textContent = 'Still connecting. This can take a moment on slow networks.';
  content.appendChild(slow);

  doc.body.appendChild(content);
  setTimeout(() => { if (!popup.closed) slow.hidden = false; }, SLOW_NETWORK_DELAY_MS);
}

type CheckoutEventType = 'opened' | 'closed' | 'redirected' | 'failed';

function emit(type: CheckoutEventType, detail: CheckoutEventDetail): void {
  document.dispatchEvent(new CustomEvent(`maytes:checkout-${type}`, { detail }));
}

const warnListener = (): void => console.warn('[maytes/checkout-button] busy listener threw');

export function assertLaunchMode(mode: unknown, caller = 'renderButton'): RenderButtonMode {
  if (mode !== 'redirect' && mode !== 'popup') {
    throw new MaytesError(MaytesErrorCode.Config, `${caller}({ mode }) must be 'redirect' or 'popup'`);
  }
  return mode;
}

export function assertRedirectOverlay(value: unknown, caller = 'renderButton'): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new MaytesError(MaytesErrorCode.Config, `${caller}({ redirectOverlay }) must be true or false`);
  }
  return value;
}

export function setInstanceBusy(state: InstanceState, busy: boolean): void {
  state.busy = busy;
  for (const view of [...state.busyViews]) {
    if (state.destroyed) return;
    // Wrapping the call turns both a throwing and a rejecting listener into a warning.
    void new Promise((done) => done(view(busy))).catch(warnListener);
  }
}

/**
 * Ends a launch's hold on the instance and, optionally, announces it. While the
 * event and busy listeners run, `state.end` is `ignore` (truthy), so a listener
 * that calls `openCheckout()` again resolves `ignored` instead of starting a
 * launch inside this one.
 */
export function release(state: InstanceState, type?: CheckoutEventType, detail?: CheckoutEventDetail): void {
  stopPopupPoll(state);
  state.popupWindow = null;
  state.restoreDetach?.();
  hideOverlay(state);
  state.end = ignore;
  if (type && !state.destroyed) emit(type, detail!);
  setInstanceBusy(state, false);
  state.end = null;
}

function holdWhileLeaving(state: InstanceState): void {
  const timer = setInterval(() => {
    if (document.visibilityState !== 'hidden') release(state);
  }, RECOVERY_DELAY_MS);
  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) release(state);
  };
  window.addEventListener('pageshow', onPageShow);
  state.restoreDetach = () => {
    clearInterval(timer);
    window.removeEventListener('pageshow', onPageShow);
    state.restoreDetach = null;
  };
}

function tryShowOverlay(state: InstanceState, variant?: 'redirect'): void {
  try {
    showOverlay(state, variant);
  } catch {
    hideOverlay(state);
  }
}

function openPopupLoader(state: InstanceState, origin: CheckoutEventDetail): Window | null {
  let popup: Window | null;
  try {
    popup = window.open('about:blank', state.popupName, popupFeatures());
  } catch {
    return null;
  }
  if (!popup || popup.closed) return null;
  state.popupWindow = popup;
  try {
    popup.focus();
    paintPopupLoadingScreen(popup, state.config.cspNonce);
  } catch {}
  tryShowOverlay(state);
  startPopupPoll(state, () => {
    if (state.end) state.end();
    else release(state, 'closed', origin);
  });
  return popup;
}

export function launchCheckout(
  state: InstanceState,
  mode: RenderButtonMode,
  source: LaunchSource,
  redirectOverlay = false,
): Promise<OpenCheckoutResult> {
  if (state.busy || state.end || state.destroyed) return Promise.resolve({ outcome: 'ignored' });
  return new Promise((resolve) => {
    const origin: CheckoutEventDetail = { instanceId: state.instanceId, source };
    let popup: Window | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let attempt: Attempt | undefined;
    const { generation } = state;

    const settle = (result: OpenCheckoutResult): boolean => {
      if (state.end !== cancel) return false;
      state.end = null;
      clearTimeout(deadline);
      resolve(result);
      return true;
    };
    const cancel = (explicit?: boolean): void => {
      if (!settle({ outcome: 'closed' })) return;
      attempt?.send({ event: 'launch_cancelled', reason: explicit ? 'explicit_cancel' : 'loader_closed' });
      closePopupWindow(popup);
      release(state, popup ? 'closed' : undefined, origin);
    };
    const fail = (reason: CheckoutFailedReason, code: FailCode, cause?: unknown): void => {
      if (!settle({ outcome: 'failed', reason })) return;
      // A rejection after the shop called handledByShop() is the shop's own redirect, not a Maytes failure.
      attempt?.send(
        attempt.handled && code === 'create_rejected'
          ? { event: 'launch_cancelled', reason: 'merchant_redirect' }
          : { event: 'launch_failed', reason: code },
      );
      closePopupWindow(popup);
      console.error(`[maytes/checkout-button] checkout failed: ${code}`);
      const detail: CheckoutFailedDetail = { ...origin, reason };
      if (cause !== undefined) detail.cause = cause;
      release(state, 'failed', detail);
    };

    // `state.end === cancel` is this launch's token: whichever of settle/cancel/fail runs first
    // clears it, so late results, poll ticks and the deadline cannot produce a second outcome.
    // After each step that runs listeners, `state.end !== cancel` means a listener ended us.
    state.end = cancel;
    setInstanceBusy(state, true);
    if (state.end !== cancel) return;

    const shouldUsePopup = mode === 'popup' && viewportWidth() > MOBILE_MAX_WIDTH;
    popup = shouldUsePopup ? openPopupLoader(state, origin) : null;
    if (popup) emit('opened', origin);
    if (state.end !== cancel) return;
    if (popup === null && redirectOverlay) tryShowOverlay(state, 'redirect');

    deadline = setTimeout(() => fail('create-checkout-rejected', 'timeout'), CREATE_DEADLINE_MS);

    void (async () => {
      let navigating = false;
      try {
        attempt = startAttempt(state, generation, source, mode);
        const result = await (attempt
          ? state.config.createCheckout(attempt.context)
          : state.config.createCheckout());
        if (state.end !== cancel) return;
        if (popup?.closed) return cancel();
        if (!isValidCheckoutResult(result)) {
          return fail('invalid-shape', 'invalid_result', new MaytesError(
            MaytesErrorCode.Config,
            'createCheckout must resolve to { checkoutId: string, checkoutUrl?: http(s) URL }',
          ));
        }
        navigating = true;
        const url = result.checkoutUrl ?? buildCheckoutUrl(
          state.config.environment,
          state.config.baseUrl,
          result.checkoutId,
        );
        const link = attempt?.link(url) ?? url;
        if (popup !== null) {
          popup.location.replace(link);
          if (settle({ outcome: 'popup' })) attempt?.send({ event: 'navigation_requested', target: 'popup' });
          return;
        }
        if (shouldUsePopup) {
          console.warn('[maytes/checkout-button] popup was blocked; redirecting instead');
        }
        const { target, cause } = navigateTopLevel(link, false);
        // The browser's error quotes the link it refused, and the launch must not reach the shop's events.
        if (target === null) return fail('navigation-blocked', 'navigation_blocked', link === url ? cause : undefined);
        if (!settle({ outcome: 'redirected', target })) return;
        attempt?.send({ event: 'navigation_requested', target });
        const detail: CheckoutRedirectedDetail = { ...origin, url, target };
        if (target === 'tab') return release(state, 'redirected', detail);
        holdWhileLeaving(state);
        emit('redirected', detail);
      } catch (err) {
        if (popup?.closed) return cancel();
        if (navigating) fail('navigation-blocked', 'navigation_error', err);
        else fail('create-checkout-rejected', 'create_rejected', err);
      }
    })();
  });
}
