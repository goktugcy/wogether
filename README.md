# Watch Together

Watch native Netflix and YouTube players together in private rooms. The browser extension adds a Watch Together action and an in-page room panel. Each participant uses their own access to the streaming site. Your room server coordinates playback, chat, and presence.

Watch Together is an independent project. Netflix and YouTube are unaffiliated with it. The name is a working project identifier.

## Run a local room server

Install Rust 1.99 or later, Node.js 24 or later, and npm. Run from the repository root on macOS or Linux.

```sh
./scripts/dev-server.sh
```

The server listens on `http://127.0.0.1:8000`. The script creates SQLite storage, applies migrations, and starts Laravel Rust. The root `npm run dev` uses the same startup script with a file watcher and Vite. Use `WATCH_PORT` to choose another port if needed.

For direct Cargo commands, including on Windows, set `DB_CONNECTION=sqlite` and `DATABASE_URL=sqlite://storage/app/watch.sqlite?mode=rwc` in `.env`, create `storage/app`, and run `cargo run --locked -- migrate` followed by `cargo run --locked -- serve`.

## Install and use the extension

```sh
cd extension
npm ci
npm run build
```

1. In Chrome, Edge, or Brave, open the browser’s extensions page, enable developer mode, and load `extension/.output/chrome-mv3` as an unpacked extension. For Edge-specific packaging use `npm run zip:edge`.
2. Open **Watch Together** from the toolbar. Enter `http://127.0.0.1:8000`, set your display name, and select **Verify and save**. Grant permission for the selected server.
3. On Netflix, select **Watch Together** next to **Play** on the featured title or in the title details. In a compact preview, use the icon to the left of **My List**. You can also start a Netflix or YouTube video and use **Watch Together** on the video page. The room opens paused in a column beside the player. Select **Invite**, then **Copy**. Hide the panel with its minimize button and reopen it from the extension toolbar.
4. Your guest opens the link. If they have already approved the room server, the extension takes them directly to the video. On first use, they select **Watch Together** in the toolbar and approve the server. Guests can also paste an invite into the extension settings. Once the participants are ready, select **Play room** or use the player controls.

For Firefox, build with `npm run zip:firefox` and temporarily load `extension/.output/firefox-mv3/manifest.json` through `about:debugging#/runtime/this-firefox`. A normal Firefox installation requires an add-on signed by Mozilla. The project does not publish or sign packages automatically. See [Development and browser installation](docs/development.md).

Loopback addresses are for testing on a single device. Participants on different devices need an HTTPS server that each device can reach. See [Self-hosting](docs/self-hosting.md).

## Guides

- [Architecture and playback synchronization](docs/architecture.md)
- [WebSocket protocol](docs/protocol.md)
- [Media adapter development](docs/media-adapters.md)
- [Manual test matrix and troubleshooting](docs/testing.md)
- [Privacy policy draft](docs/privacy.md)
- [Security policy](SECURITY.md) and [contribution guide](CONTRIBUTING.md)

Netflix’s playback interface is undocumented. Validate supported surfaces in signed-in accounts before depending on it. Live YouTube playback and platform variants can have different constraints. The test guide records the scope of verified behavior. [Netflix terms](https://help.netflix.com/legal/termsofuse) · [YouTube terms](https://www.youtube.com/t/terms)
