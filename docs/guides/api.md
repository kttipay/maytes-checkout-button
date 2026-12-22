# API reference

Every option, method and default of the `@maytes/checkout-button` browser SDK.

`Maytes` is a callable factory, like `Stripe()`. Each call returns an isolated instance. From the script tag it is `window.Maytes`; from npm it is `import { Maytes } from '@maytes/checkout-button'`.

## `Maytes(options)`

| Option | Type | Description |
|---|---|---|
| `createCheckout` | `(context?) => Promise<{ checkoutId: string; checkoutUrl?: string }>` | Required. Called when the shopper clicks; asks your server for a checkout. Throw (or reject) to report a failure. `context` is passed only for a launch that sends [attempt reports](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/reporting.md); leave it out of your checkout request. If you send the shopper elsewhere yourself instead of returning a checkout, call `context?.handledByShop()` first; see [Reporting](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/reporting.md). The SDK stops waiting after 30 seconds. |
| `environment` | `'sandbox' \| 'production'` | Required. Which Maytes environment the checkout opens in when you don't return `checkoutUrl`: `sandbox` opens `https://sandbox-checkout.maytes.co`, `production` opens `https://checkout.maytes.co`. |
| `reporting` | `'off' \| 'shown' \| 'attempts'` | Optional, default `'shown'`. What the button reports to Maytes. `'attempts'` also adds the launch to the checkout link. Any other value means `'off'`. See [Reporting](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/reporting.md). |

Returns a `MaytesSDK` instance. Invalid options throw `MaytesError` with `code: 'CONFIG'`.

An optional second argument, `{ cspNonce }`, sets a nonce on the styles the SDK injects; see [Security and CSP](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/security-csp.md).

## Instance methods

| Method | Returns | Description |
|---|---|---|
| `renderButton(container, options?)` | `() => void` | Renders the button into `container` (an `HTMLElement`) and returns a function that removes it. |
| `openCheckout({ mode?, redirectOverlay? })` | `Promise<OpenCheckoutResult>` | Starts the checkout from your own button, exactly as a click on the rendered button does. Takes the same `mode` and `redirectOverlay` as `renderButton()`. Call it inside your click handler, before any `await`. Resolves with how the launch ended and never rejects. See [Using your own button](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/own-button.md). |
| `redirectToCheckout({ checkoutId, replace? })` | `void` | Sends the current tab to a checkout you already created, without a button. `replace: true` replaces the history entry. Inside an iframe it navigates the top-level window and throws `MaytesError` if the browser refuses. |
| `instanceId` | `string` | Read-only id of this instance. Every `maytes:checkout-*` event carries it as `event.detail.instanceId`. |
| `onBusyChange(listener)` | `() => void` | Calls `listener(true)` when a launch on this instance starts and `listener(false)` when it ends. After a same-tab launch it stays busy until the page leaves, comes back from the back button, or is still visible 8 seconds later. Returns a function that stops listening. Useful to disable your own Pay button. |
| `checkoutUrl({ checkoutId })` | `string` | Builds the hosted checkout URL for a checkout you already created. |
| `setReporting?(mode)` | `void` | Changes `reporting` without recreating the instance. Reports for a launch already under way stop, and it is not added to the checkout link. |
| `destroy()` | `void` | Tears down the instance: buttons, listeners, the overlay and a popup that hasn't loaded yet. Idempotent. |

Call `destroy()` when the page or component goes away, or when you need an instance with a different `environment`. Don't call it because your own code saw the payment succeed: that can tear down a checkout that's still in progress. To remove one button, call the function `renderButton()` returned.

## `renderButton` options

| Option | Type | Default | Description |
|---|---|---|---|
| `label` | `string` | `'Split with'` | Text before the Maytes logo. The accessible name is `"<label> Maytes"`. |
| `block` | `boolean` | `false` | `true` makes the button fill the width of its container. |
| `mode` | `'popup' \| 'redirect'` | `'popup'` | `'popup'` opens a centred window on desktop and falls back to the same tab on phones or when the popup is blocked. `'redirect'` always uses the same tab. |
| `radius` | `number` | the default pill | Corner radius in whole pixels, from 0 to 999, and at most half the `height` when `height` is set. Use it to match neighbouring buttons. |
| `height` | `number` | the default height | Button height in whole pixels, from 40 to 55. A button with a `height` keeps its label on one line. |
| `redirectOverlay` | `boolean` | `false` | `true` shows the Maytes loading overlay while `createCheckout` runs whenever the checkout opens in the same tab (redirect mode, phones, blocked popups). See [Popup, redirect and iframes](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/launch-behaviour.md). |

Two buttons rendered from one instance share one checkout at a time: clicks and `openCheckout()` are ignored while that instance has a launch under way, including the moments a same-tab launch is leaving the page.

## Fitting next to wallet buttons

In an express-checkout row next to Apple Pay, Google Pay or Link, match the row's height and corners:

```ts
import { Maytes } from '@maytes/checkout-button';

const maytes = Maytes({ createCheckout, environment: 'sandbox' });
maytes.renderButton(document.getElementById('maytes-slot')!, { block: true, radius: 6, height: 48 });
```

That matches Stripe's Express Checkout Element at `buttonHeight: 48` with 6px corners. The colours, logo and label stay Maytes'. Without `radius` and `height` the button renders exactly as before. Invalid values throw `MaytesError` (`CONFIG`).

## Styling with CSS custom properties

The button reads three CSS custom properties, so you can style it from your own CSS or bind it to your design tokens:

| Property | Default | Sets |
|---|---|---|
| `--maytes-button-height` | the button's natural height | Minimum height. Keep it from 40px to 55px. |
| `--maytes-button-radius` | `999px` (the pill) | Corner radius. |
| `--maytes-button-font-size` | `14px` | Label size. |

```css
.express-row {
  --maytes-button-height: 48px;
  --maytes-button-radius: var(--radius-md);
}
```

Set them on the button's container; they're inherited. The `height` and `radius` options set the same properties on the button and validate them; values set in CSS aren't validated. A button given a `height` option also keeps its label on one line. Colours, logo and label stay Maytes'.

## Examples

```ts
import { Maytes } from '@maytes/checkout-button';

const maytes = Maytes({
  environment: 'production',
  createCheckout: async () => {
    const res = await fetch('/api/maytes/checkout', { method: 'POST' });
    if (!res.ok) throw new Error('Could not create the Maytes checkout');
    return res.json();
  },
});

const removeButton = maytes.renderButton(document.getElementById('maytes-button')!, {
  label: 'Split with',
  block: true,
  mode: 'redirect',
});

const url = maytes.checkoutUrl({ checkoutId: '019fbb9e-ecd1-7059-99f3-f8bf47b63931' });
maytes.redirectToCheckout({ checkoutId: '019fbb9e-ecd1-7059-99f3-f8bf47b63931', replace: true });

removeButton();
maytes.destroy();
```

## Errors

`MaytesError` (exported from the package) is thrown for invalid configuration: options that aren't an object, a missing `createCheckout`, an unknown `environment`, a `renderButton` container that isn't an `HTMLElement`, an unknown `mode`, or a call on a destroyed instance. Its `code` is always `'CONFIG'`. Problems after the click (your request failing, the wrong response shape) are reported as [events](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/events.md), not thrown.

Next: [Events](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/events.md) · [Popup, redirect and iframes](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/launch-behaviour.md)
