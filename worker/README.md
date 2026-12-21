# Button events collector

Receives the opt-in launch reports the SDK posts to `https://js.maytes.co/v1/button-events` and keeps daily totals per site. It is deployed separately from the SDK and calls no Maytes application service.

## Configure

`SITES` is a JSON map from a shop's HTTPS origin to a short key and the environments it may report:

```json
{ "https://shop.example": { "key": "s1", "envs": ["sandbox"] } }
```

A site can also set `"amplitude": true` to have the Worker forward each accepted report to Amplitude as an event (`button_launch_started`, `button_navigation_requested`, `button_launch_failed`, `button_launch_cancelled`). Forwarding is off by default, needs the `AMPLITUDE_API_KEY` secret, and happens after the report is stored and the shopper's request has been answered, so Amplitude being slow or down changes nothing for the shopper. The event's device is the attempt's keyed digest, so no raw attempt ID, origin, address, user ID or location is sent; the properties are `site`, `env`, `sdk`, `source`, `mode` and, where they apply, `target` or `reason`. Repeated reports are dropped by `insert_id`. EU projects set `AMPLITUDE_URL` to `https://api.eu.amplitude.com/2/httpapi`. A refused or failed forward is logged as `{"forward": "amplitude_failed", "site": key, "reason": status}`. Check the project's own IP and location settings in Amplitude too.

`SDK_VERSIONS` is a comma-separated list of accepted SDK versions. Add a version here and deploy before publishing it, and keep every version shops still pin. A dev-channel build (`/dev/`) stamps its version as `<package version>-dev.<7-character commit>` and is accepted without being listed, so the totals keep dev builds apart from releases.

`DIGEST_KEY` is a secret: a random value of at least 32 bytes. Each attempt is stored, and sent to Amplitude, only as `HMAC-SHA256(DIGEST_KEY, [site, env, attemptId])`. The attempt ID itself reaches the shop's own server through `createCheckout`, so an unkeyed hash would let anyone holding the ID find its events. Without the key the Worker stores nothing and answers 503. Changing it starts new digests: a launch whose start and outcome straddle the change counts as two half-attempts.

`OPERATOR_TOKEN` is a secret. Without it the totals cannot be read.

```sh
openssl rand -hex 32 | npx wrangler secret put DIGEST_KEY -c worker/wrangler.jsonc
npx wrangler secret put OPERATOR_TOKEN -c worker/wrangler.jsonc
npx wrangler secret put AMPLITUDE_API_KEY -c worker/wrangler.jsonc
npx wrangler deploy -c worker/wrangler.jsonc
```

## Read and remove

```sh
curl https://js.maytes.co/v1/button-events -H "Authorization: Bearer $TOKEN" -H "x-site: s1" -H "x-env: sandbox"
curl -X DELETE https://js.maytes.co/v1/button-events -H "Authorization: Bearer $TOKEN" -H "x-site: s1" -H "x-env: sandbox"
```

Totals are keyed by `day:sdk:source:mode`. `started` counts start reports, outcomes are counted as `event:target` or `event:reason`, and `paired`, `start_only`, `terminal_only` and `conflicted` describe report completeness. Delete a site's data before removing it from `SITES`.

The failure share is all `launch_failed:*` counts divided by all outcome counts except `launch_cancelled:merchant_redirect`. A missing outcome does not mean the shopper gave up.

## Delivery health

Each refused report is logged as `{"drop": reason, "site": key}`, where the reason is `unknown_origin`, `throttled`, `content_type`, `too_large`, `invalid`, `unknown_version`, `environment` or `write_failed`; a broken `SITES` value logs `bad_registry`. These counts are only in the logs, not in the totals, so check them before reading a rate and treat intervals with drops as incomplete. Invocation logs are off, so bodies, headers and addresses are not logged.

## Run locally

```sh
npx wrangler dev -c worker/wrangler.jsonc --local-protocol https
```

Without `--local-protocol https` every request returns 404.

## Retention

Pairing data is deleted 72 hours after the first report of an attempt and daily totals after 90 days.
