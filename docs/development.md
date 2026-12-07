# Development

Use the root Laravel Rust backend and the WXT project in `extension/`. Install Rust 1.99 or newer and Node.js 24 or newer.

```sh
./scripts/dev-server.sh
cd extension
npm ci
npm run dev
```

For deterministic checks, run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked` from the root. Run `npm run typecheck`, `npm run lint`, and `npm test` in `extension/`. See [protocol generation](../protocol/README.md) when updating wire types.

## Chromium workflow

Build with `npm run build`. Use developer mode to load `.output/chrome-mv3` in Chrome, Edge, or Brave. Chrome 116 or later is the minimum target for the Manifest V3 WebSocket keepalive strategy. Configure an explicitly allowed backend from the options page.

## Firefox workflow

Run `npm run zip:firefox`. Use **Load Temporary Add-on** in `about:debugging#/runtime/this-firefox` to load the generated manifest. Firefox 142 or later is the packaging target. The manifest uses an event page and declares required room data categories. Distribution outside temporary developer installation requires a signed artifact and policy review.

## End-to-end tests

```sh
cd extension
npx playwright install chromium
npm run build
npm run test:e2e
WATCH_LIVE=1 npm run test:e2e
npm run zip:edge
WATCH_TEST_BUNDLE=edge npm run test:e2e
```

The suite starts a temporary Laravel application on loopback port 8787, uses SQLite, and uses a separate Chromium profile. It grants the fixture server permission in a temporary copy of the extension manifest. The default suite uses deterministic page fixtures with a native media element. The opt-in suite reaches real YouTube and is subject to platform and network availability. Manual Firefox, Edge, Brave, and signed-in Netflix validation use the [manual test matrix](testing.md).

## Packaging

Run `npm run zip`, `npm run zip:edge`, and `npm run zip:firefox`. The ZIP files appear in `.output/`. Packages use `https://watch.wogether.live` as the default room server and grant it access at installation. An operator can build with `WXT_HOSTED_URL=https://watch.example.com` to ship another default. Users can still enter any server in the extension settings. The manually triggered packaging workflow creates downloadable CI artifacts.

## Store releases and updates

Store installations update themselves when the store publishes a new version. Packages loaded in developer mode and temporary Firefox add-ons don't update. Load the new package from the GitHub Release instead.

Submit the first version of each store listing by hand. [Store listings](store-listing.md) has the descriptions, images, privacy answers, and reviewer notes. Then add that store's credentials as GitHub Actions repository secrets. After a version tag publishes the GitHub Release, CI submits the new packages to each store that has credentials. It skips the others. `npx wxt submit init` in `extension/` walks through creating the values.

| Store | Repository secrets |
| --- | --- |
| Chrome Web Store (one-time developer registration fee) | `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, and the `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` and `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` of a Google Cloud service account with Chrome Web Store API access to the publisher |
| Microsoft Edge Add-ons | `EDGE_PRODUCT_ID`, plus `EDGE_CLIENT_ID` and `EDGE_API_KEY` from the Partner Center publish API settings |
| Firefox Add-ons | `FIREFOX_JWT_ISSUER` and `FIREFOX_JWT_SECRET` from the AMO API keys page |

The wogether.live site reads the newest release when it builds. To rebuild it after each release, add the site's deploy hook URL as the `SITE_DEPLOY_HOOK` repository secret. Without it, CI skips that step.

Each store reviews new versions, which can delay updates. Chrome and Edge listings can be unlisted or hidden. Installed copies still update. Firefox receives the add-on ID `extension@wogether.live` and the sources ZIP for review. A listed Firefox add-on updates from AMO.

Updating the extension clears room sessions. A downloaded update therefore waits until no tab is in a room. The new version then restores the room script in open Netflix and YouTube tabs without a page reload.
