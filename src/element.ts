import { Maytes, MaytesError, MaytesErrorCode } from '@maytes/checkout-button';
import type {
  CheckoutClosedDetail,
  CheckoutFailedDetail,
  CheckoutOpenedDetail,
  CheckoutRedirectedDetail,
  CreateCheckoutFn,
  MaytesEnvironment,
  MaytesSDK,
  OpenCheckoutOptions,
  OpenCheckoutResult,
  RenderButtonCleanup,
  Reporting,
  RenderButtonMode,
  RenderButtonOptions,
} from '@maytes/checkout-button';

export const MAYTES_CHECKOUT_BUTTON_TAG = 'maytes-checkout-button';

export interface ElementConfigFailedDetail {
  reason: 'config';
  cause: unknown;
}

export type MaytesElementFailedDetail = CheckoutFailedDetail | ElementConfigFailedDetail;

const OBSERVED_ATTRIBUTES = ['environment', 'nonce', 'mode', 'label', 'block', 'radius', 'height', 'reporting'];
const INSTANCE_ATTRIBUTES = new Set(['environment', 'nonce']);

const FORWARDED_EVENTS = new Map<string, string>([
  ['maytes:checkout-opened', 'maytes-opened'],
  ['maytes:checkout-closed', 'maytes-closed'],
  ['maytes:checkout-redirected', 'maytes-redirected'],
  ['maytes:checkout-failed', 'maytes-failed'],
]);

type SdkEventDetail = CheckoutOpenedDetail | CheckoutClosedDetail | CheckoutRedirectedDetail | CheckoutFailedDetail;

const BaseElement = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

function numberAttribute(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  return Number(value);
}

export function readButtonOptions(element: Element): RenderButtonOptions {
  const options: RenderButtonOptions = { block: element.hasAttribute('block') };
  const mode = element.getAttribute('mode');
  if (mode !== null) options.mode = mode as RenderButtonMode;
  const label = element.getAttribute('label');
  if (label !== null) options.label = label;
  const radius = numberAttribute(element.getAttribute('radius'));
  if (radius !== undefined) options.radius = radius;
  const height = numberAttribute(element.getAttribute('height'));
  if (height !== undefined) options.height = height;
  return options;
}

export class MaytesCheckoutButtonElement extends BaseElement {
  private checkoutCallback: CreateCheckoutFn | null = null;
  private maytes: MaytesSDK | null = null;
  private removeButton: RenderButtonCleanup | null = null;
  private launching = false;
  private recreatePending = false;
  private listening = false;

  static get observedAttributes(): string[] {
    return OBSERVED_ATTRIBUTES;
  }

  get createCheckout(): CreateCheckoutFn | null {
    return this.checkoutCallback;
  }

  set createCheckout(callback: CreateCheckoutFn | null) {
    this.checkoutCallback = typeof callback === 'function' ? callback : null;
    this.mount();
  }

  get reporting(): Reporting | null {
    return this.getAttribute('reporting') as Reporting | null;
  }

  set reporting(mode: Reporting | null | undefined) {
    this.setAttribute('reporting', mode ?? 'off');
  }

  get instanceId(): string | null {
    return this.maytes?.instanceId ?? null;
  }

  open(options?: OpenCheckoutOptions): Promise<OpenCheckoutResult> {
    if (this.maytes === null) return Promise.resolve({ outcome: 'ignored' });
    return this.maytes.openCheckout(options);
  }

  connectedCallback(): void {
    const own = this as unknown as Record<string, unknown>;
    for (const name of ['createCheckout', 'reporting']) {
      if (!Object.prototype.hasOwnProperty.call(this, name)) continue;
      const value = own[name];
      delete own[name];
      own[name] = value;
    }
    this.mount();
  }

  disconnectedCallback(): void {
    queueMicrotask(() => {
      if (!this.isConnected) this.unmount();
    });
  }

  attributeChangedCallback(name: string, previous: string | null, next: string | null): void {
    if (previous === next) return;
    if (this.maytes === null) {
      this.mount();
      return;
    }
    if (name === 'reporting') {
      this.maytes.setReporting?.(this.reporting ?? 'shown');
      return;
    }
    if (INSTANCE_ATTRIBUTES.has(name)) {
      this.recreateWhenIdle();
      return;
    }
    this.renderButton(this.maytes);
  }

  private mount(): void {
    if (!this.isConnected || this.checkoutCallback === null || this.maytes !== null) return;
    const nonce = this.getAttribute('nonce');
    let maytes: MaytesSDK;
    try {
      maytes = Maytes(
        {
          createCheckout: (...args) => this.startCheckout(...args),
          environment: this.getAttribute('environment') as MaytesEnvironment,
          reporting: this.reporting ?? 'shown',
        },
        nonce === null ? undefined : { cspNonce: nonce },
      );
    } catch (error) {
      this.reportConfigError(error);
      return;
    }
    this.maytes = maytes;
    maytes.onBusyChange((busy) => this.busyChanged(busy));
    this.listen();
    this.renderButton(maytes);
  }

  private renderButton(maytes: MaytesSDK): void {
    let removeButton: RenderButtonCleanup;
    try {
      removeButton = maytes.renderButton(this, readButtonOptions(this));
    } catch (error) {
      this.reportConfigError(error);
      return;
    }
    this.removeButton?.();
    this.removeButton = removeButton;
  }

  private recreateWhenIdle(): void {
    if (this.launching) {
      this.recreatePending = true;
      return;
    }
    this.unmount();
    this.mount();
  }

  private readonly forward = (event: Event): void => {
    const maytes = this.maytes;
    const name = FORWARDED_EVENTS.get(event.type);
    if (maytes === null || name === undefined) return;
    const detail = (event as CustomEvent<SdkEventDetail | undefined>).detail;
    if (detail?.instanceId !== maytes.instanceId) return;
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  };

  private busyChanged(busy: boolean): void {
    this.launching = busy;
    if (busy || !this.recreatePending) return;
    this.recreatePending = false;
    queueMicrotask(() => this.recreateWhenIdle());
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    for (const type of FORWARDED_EVENTS.keys()) document.addEventListener(type, this.forward);
  }

  private unlisten(): void {
    if (!this.listening) return;
    this.listening = false;
    for (const type of FORWARDED_EVENTS.keys()) document.removeEventListener(type, this.forward);
  }

  private reportConfigError(error: unknown): void {
    if (!(error instanceof MaytesError)) throw error;
    console.error('[maytes/checkout-button] <maytes-checkout-button> configuration error:', error);
    const detail: ElementConfigFailedDetail = { reason: 'config', cause: error };
    this.dispatchEvent(new CustomEvent('maytes-failed', { detail, bubbles: true, composed: true }));
  }

  private startCheckout(...args: Parameters<CreateCheckoutFn>): ReturnType<CreateCheckoutFn> {
    const callback = this.checkoutCallback;
    if (callback === null) {
      return Promise.reject(new MaytesError(MaytesErrorCode.Config, '<maytes-checkout-button> has no createCheckout'));
    }
    return callback(...args);
  }

  private unmount(): void {
    this.unlisten();
    this.removeButton?.();
    this.removeButton = null;
    this.maytes?.destroy();
    this.maytes = null;
    this.launching = false;
    this.recreatePending = false;
  }
}

export function defineMaytesCheckoutButton(): boolean {
  if (typeof customElements === 'undefined') return false;
  if (customElements.get(MAYTES_CHECKOUT_BUTTON_TAG) === undefined) {
    customElements.define(MAYTES_CHECKOUT_BUTTON_TAG, MaytesCheckoutButtonElement);
  }
  return true;
}

defineMaytesCheckoutButton();

declare global {
  interface HTMLElementTagNameMap {
    'maytes-checkout-button': MaytesCheckoutButtonElement;
  }
}
