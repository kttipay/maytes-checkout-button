# Checkout button reporting

What the button reports to Maytes, how to turn it on or off, and how to check it. The `reporting` option needs SDK 1.3.0 or later. Earlier versions send the shown estimate and have no switch.

## What happens by default?

**The default is `shown`.** If you omit `reporting`, the button continues to send a visibility estimate in sandbox and production. It sends no launch, cancellation or failure reports. Upgrading alone does not opt your store into checkout attempt reporting.

| Setting | When a rendered button becomes visible | When checkout starts |
|---|---|---|
| `shown` (default) | Sends the shown estimate | No attempt reports |
| `off` | No shown estimate | No attempt reports |
| `attempts` (opt-in) | Sends the shown estimate | Sends up to two reports per accepted launch, and adds the launch to the checkout link |

The setting applies to one SDK instance. It controls button diagnostics only. Your usual checkout requests, script downloads, local event handlers and hosted checkout still work. Configure each separate button instance or provider.

## Wait for permission

If your store needs permission before sending any report, initialize the SDK with `reporting: 'off'` **before rendering**. Omitting the setting enables the shown estimate. Supply your existing checkout callback, an element with the ID `maytes-button` and your store's permission listener.

```ts
import { Maytes } from '@maytes/checkout-button'

declare function onPermissionChange(listener: (granted: boolean) => void): () => void

const button = Maytes({
  environment: 'sandbox',
  reporting: 'off',
  createCheckout: () => createCheckout()
})

button.renderButton(document.getElementById('maytes-button')!)

const unsubscribe = onPermissionChange(granted => {
  button.setReporting(granted === true ? 'attempts' : 'off')
})
```

The wrapper above passes no reporting data to your existing checkout function. Here `onPermissionChange` is your store's integration with its consent manager. Have it supply the initial permission and later changes. Keep the setting at `off` while permission is unknown. For visibility estimates alone, use `'shown'` instead of `'attempts'` when permission is granted. Call `unsubscribe()` and `button.destroy()` on unmount.

With React, set `reporting` on `MaytesProvider`. Leaving the prop out, or passing `undefined`, means the default `shown`, so write `reporting={granted ? 'attempts' : 'off'}` when `off` must hold until permission arrives. For the web component, set the `reporting` attribute or property before mounting the button. Setting the property to `null` or `undefined` means `off`, while removing the attribute restores the default `shown`. For a script tag, pass the same option to `window.Maytes`. A mode change stops future reports for an in-progress attempt. It cannot recall a request already sent. Enabling reporting later does not replay earlier launches.

## What leaves the browser?

**Shown estimate.** When at least half of a rendered button intersects the viewport in a visible tab, the SDK can request `https://js.maytes.co/button-shown.txt` once per window and page path. The request includes the SDK version and environment. The SDK sets `referrerPolicy: 'strict-origin'`, which can send your site’s origin even if the page normally omits a referrer. The SDK uses the page path locally for deduplication. It does not include the path or query in the report. This is an estimate: CSS-hidden elements can still count, and a page that shows both sandbox and production buttons reports only the first. Calling `openCheckout` without rendering a button sends no shown estimate.

**Attempt reports.** These are stored only for stores enrolled in the diagnostics pilot. Enable `attempts` only after receiving the required permission. With this mode enabled, an accepted button press or `openCheckout` call can send a start and one outcome to `https://js.maytes.co/v1/button-events`. A new random ID pairs those reports for that launch. Each report also contains the SDK and schema versions, environment, launch source and requested mode. When applicable, the outcome includes a navigation target or a short failure or cancellation code. A navigation request alone cannot tell you whether a shopper arrived or paid. For stores enrolled for it, Maytes also passes each report to its analytics provider (Amplitude) as an event with the same fields. The provider receives a one-way digest of the pairing ID in place of the ID, and no shop origin, shopper address or shopper identity.

The SDK omits cookies on both reports and writes no tracking ID to browser storage. The attempt request suppresses the referrer. The browser can supply the site origin. As with any network request, Cloudflare receives connection information including the IP address and browser details. Neither report contains checkout URLs, checkout IDs, order contents, prices, customer contact details or raw errors. The button sends no requests directly to Amplitude.

**Storage during the pilot.** The reporting service uses a site-specific digest of the random ID to pair reports and detect duplicates. It keeps pairing data for 72 hours and daily counts for 90 days. The existing shown estimate is separate.

**Linking a launch to its checkout.** From 1.4.0, with `attempts` on, the button also adds the launch's random ID, SDK version, source and mode to the Maytes checkout link, after the `#`. The Maytes checkout page removes them and tells Maytes which checkout that launch opened. Maytes uses this to count how many launches lead to an authorised or captured checkout, and keeps it for about 90 days. This applies to every store with `attempts` on, enrolled in the pilot or not. The ID is new for every launch and contains nothing about the shopper. Once it is saved with a checkout, Maytes can connect that launch to the shopper who used the checkout, so ask for permission on that basis. With `shown` or `off`, nothing is added to the link.

**Your checkout integration.** Your server needs no change. Leave your `createCheckout` request as it is, and do not send the callback context to your server or add it to order metadata.

## Keep your own redirects out of the failure count

When `createCheckout` decides not to create a checkout and sends the shopper somewhere else itself, such as a details form before checkout, call `context?.handledByShop()` first. Without it, the rejection that follows counts as a failed launch. With it, the launch is recorded as a cancellation with the code `merchant_redirect`.

```ts
import { Maytes } from '@maytes/checkout-button'

declare function needsDetails(): boolean
declare function showDetailsForm(): void
declare function createCheckout(): Promise<{ checkoutId: string }>

const button = Maytes({
  environment: 'sandbox',
  reporting: 'attempts',
  createCheckout: async context => {
    if (needsDetails()) {
      context?.handledByShop()
      showDetailsForm()
      throw new Error('details needed')
    }
    return createCheckout() // do not pass the context on
  }
})
```

`context` is only supplied when the launch sends attempt reports, so use `context?.`. The marker only changes how a rejection is recorded. A launch that stalls past the 30-second limit is still recorded as a timeout failure, and a successful create ignores the marker.

## Verify your configuration

In sandbox, open your browser’s Network panel and filter by `js.maytes.co`. Test in a fresh tab for each mode. Distinguish the SDK download from the two reporting paths.

1. With `off`, neither reporting path should appear when you show the button and start checkout.
2. With the default setting, only the shown estimate should appear for a qualifying button.
3. With `attempts`, check that an accepted launch can send a start and an outcome with the same ID. A second accepted launch should use a different ID.
4. With `attempts`, the checkout should open as usual, with no `#maytes-launch` part left in its address once it has loaded.
5. Withdraw permission while your server is creating the checkout. No further diagnostic report should be sent for that launch, and it is not added to the checkout link. Checkout should still work.

If your Content Security Policy restricts `connect-src`, allow `https://js.maytes.co` there to receive reports. A blocked or lost report does not delay checkout. Reports from a store that is not enrolled in the pilot are refused, and each one shows as a CORS error in the browser console. To disable reporting, set `reporting: 'off'` explicitly.
