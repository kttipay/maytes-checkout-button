# Events

The four `maytes:checkout-*` events the button dispatches, and how to listen to them.

The button reports what happened with `CustomEvent`s on `document`. Use them for your own UI; your webhook and capture remain the source of truth for payment.

| Event | When | `event.detail` |
|---|---|---|
| `maytes:checkout-opened` | A blank popup opened, before `createCheckout` runs. A `failed` or `closed` event can follow. | `{ instanceId, source }` |
| `maytes:checkout-closed` | The popup was closed while your page was still open, usually by the shopper. Pressing Esc on the page overlay closes the popup and fires it too. (When the checkout finishes, it sends your page to your `return_url` instead.) Cancelling a launch that has no popup resolves `closed` but fires no event. | `{ instanceId, source }` |
| `maytes:checkout-redirected` | The page was asked to go to the checkout without a popup. It does not mean the checkout loaded. | `{ url, target, instanceId, source }`, where `url` is the checkout link without the launch that `reporting: 'attempts'` adds, and `target` is `'self'` (this tab), `'top'` (the page around your iframe) or `'tab'` (a new tab) |
| `maytes:checkout-failed` | The checkout could not open. | `{ reason, cause?, instanceId, source }`, where `reason` is `'create-checkout-rejected'`, `'invalid-shape'` or `'navigation-blocked'`. With `reporting: 'attempts'`, `cause` is left out when the browser refuses to open the checkout, because its message can contain the launch |

```ts
import type { CheckoutFailedDetail, CheckoutRedirectedDetail } from '@maytes/checkout-button';

document.addEventListener('maytes:checkout-failed', (event) => {
  const { reason } = (event as CustomEvent<CheckoutFailedDetail>).detail;
  showMessage(reason === 'create-checkout-rejected'
    ? 'We could not start Split with Maytes. Please try again.'
    : 'Split with Maytes is unavailable right now.');
});

document.addEventListener('maytes:checkout-redirected', (event) => {
  const { target } = (event as CustomEvent<CheckoutRedirectedDetail>).detail;
  if (target === 'tab') showMessage('Split with Maytes opened in a new tab.');
});
```

Every `detail` also carries `instanceId`, the id of the instance that sent it (`maytes.instanceId`), and `source`: `'button'` for a click on a rendered button, `'api'` for `openCheckout()`. With several instances on one page, filter by id:

```ts
import { Maytes } from '@maytes/checkout-button';

const maytes = Maytes({ createCheckout, environment: 'sandbox' });

document.addEventListener('maytes:checkout-closed', (event) => {
  if (event.detail.instanceId !== maytes.instanceId) return;
  showMessage('Split with Maytes was closed.');
});
```

- `failed` reasons: `create-checkout-rejected` means your `createCheckout` threw, rejected or had not answered after 30 seconds. `invalid-shape` means it didn't resolve to `{ checkoutId, checkoutUrl? }`; `navigation-blocked` means the browser refused to open the checkout, for example when an iframe is denied both the top-level navigation and a new tab.
- A blocked popup is not a failure: the button opens the checkout in the same tab and dispatches `maytes:checkout-redirected`.
- There are no completion callbacks by design: in redirect mode your page is gone before the checkout finishes, and the hosted checkout returns the shopper to your `return_url`.
- In React, Vue or another framework, add listeners when the component mounts and remove them when it unmounts.

Next: [Popup, redirect and iframes](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/launch-behaviour.md) · [Troubleshooting](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/troubleshooting.md)
