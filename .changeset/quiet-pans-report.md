---
"@maytes/checkout-button": minor
---

Add a `reporting` option (`'off'`, `'shown'` by default, or `'attempts'`) with `setReporting()`, a React `reporting` prop and a `reporting` attribute on the web component.

Launch fixes:

- A second tap while a same-tab checkout is loading no longer creates a second checkout.
- A `createCheckout` that has not answered after 30 seconds now fails the launch.
- Closing the loading popup, pressing Esc or destroying the instance settles `openCheckout()` with `closed`.
- A cancelled "Leave site?" prompt no longer leaves the overlay stuck.
- A throwing `onBusyChange` listener or a blocked `window.open` no longer locks the button.
- A browser navigation error is reported as `navigation-blocked` instead of `create-checkout-rejected`.
- `createCheckout` and `reporting` set on the web component before it is defined are no longer ignored.

Behaviour to check in your integration:

- `openCheckout()` called synchronously from a `maytes:checkout-*` listener or an `onBusyChange` callback now resolves `ignored`. Call it from the shopper's next click instead.
- After a same-tab launch the instance stays busy while the page leaves.
- The console message for a failed launch no longer includes your error. Read it from the `maytes:checkout-failed` event's `cause`.
