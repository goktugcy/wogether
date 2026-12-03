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

Run `npm run zip`, `npm run zip:edge`, and `npm run zip:firefox`. The ZIP files appear in `.output/`. An operator can build with `WXT_HOSTED_URL=https://watch.example.com` to supply a hosted default while preserving custom backend support. The manually triggered packaging workflow creates downloadable CI artifacts. Publishing and signing are separate release steps.
