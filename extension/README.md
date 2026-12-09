# Wogether browser extension

This directory holds the complete source of the Wogether extension for Chrome, Edge, Opera, and Firefox. The packages are built with [WXT](https://wxt.dev), Vite, React, and TypeScript. The bundler compiles and minifies the TypeScript, so the published files differ from these sources.

## Build the store packages

Requirements: macOS, Linux, or Windows with Node.js 24 or later and npm 10 or later. No other tools are needed. `protocol/generated.ts` is committed, so building doesn't require the Rust server.

```sh
npm ci
npm run zip:firefox
```

The Firefox package is written to `.output/wogether-extension-<version>-firefox.zip`, and its unpacked files are in `.output/firefox-mv3/`. Use `npm run zip` for Chrome, `npm run zip:edge` for Edge, and `npm run zip:opera` for Opera. Each package is written to `.output/` in the same way.

## Check the sources

```sh
npm run typecheck
npm run lint
npm test
```

The extension needs a Wogether room server to create or join rooms. See the repository's README to run one locally.
