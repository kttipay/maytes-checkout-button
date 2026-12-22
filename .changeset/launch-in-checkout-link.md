---
'@maytes/checkout-button': minor
---

With `reporting: 'attempts'`, the button now adds the launch's random ID, SDK version, source and mode to the Maytes checkout link, after the `#`. The checkout page reads and removes them, so Maytes can count how many launches lead to a paid checkout. Your server needs no change, and `shown` and `off` add nothing. If you use `attempts`, read [the reporting guide](https://github.com/kttipay/maytes-checkout-button/blob/main/docs/guides/reporting.md) before upgrading: a launch can now be connected to the shopper who used the checkout.
