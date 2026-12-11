# Wogether

Watch native Netflix, YouTube, and Disney+ players together in private rooms. The browser extension adds a Wogether action and an in-page room panel. Each participant uses their own access to the streaming site. Your room server coordinates playback, chat, and presence.

Wogether is self-hosted. There is no public or default server: you run your own, or join one that someone shares with you. Room data stays on that server. [Privacy](docs/privacy.md)

Wogether is an independent project. Netflix, YouTube, and Disney+ are unaffiliated with it.

## Install on a server

Download the installer for your Linux server from [GitHub Releases](https://github.com/goktugcy/wogether/releases/latest) and run it with your domain. The package includes a ready-to-load Docker image. [Installation and HTTPS setup](docs/self-hosting.md#one-command-release-installer)

The installer adds the `wogether` command. Run `wogether --status` to check the server, `wogether --update` to install the latest release, and `wogether --uninstall` to remove Wogether and its data. The server installs new releases automatically every hour while no one is connected. Run `wogether --auto-update off` to update only by hand. If you installed with `sudo`, use `sudo` for these commands too. [Server commands](docs/self-hosting.md#server-commands)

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

1. Build the package for your browser from `extension/`. Run `npm run zip:edge` for Edge and load `extension/.output/edge-mv3` from `edge://extensions`. Run `npm run zip:opera` for Opera and load `extension/.output/opera-mv3` from `opera://extensions`. For Chrome or Brave, run `npm run zip` and load `extension/.output/chrome-mv3`. Enable developer mode before loading the unpacked extension. After updating the package, reload the extension in the same browser.
2. Agree to the privacy notice that opens after installation. Wogether has no default server, so enter your own server's address, such as `http://127.0.0.1:8000` for the local one, set your display name, select **Verify and save**, and grant permission for the server. Later, select the Wogether toolbar icon to change the server or join a room from an invitation link.
3. On Netflix, select **Wogether** next to **Play** on the featured title or in the title details. In a compact preview, use the icon to the left of **My List**. You can also start a Netflix or YouTube video and use **Wogether** on the video page. On Disney+, select **Wogether** after the title's actions, beside **Play**, or use the Wogether logo in the upper-right corner of the player. The room opens paused in a column beside the player. Select **Invite**, then **Copy**. Hide the panel with its minimize button and reopen it with the **Wogether** button on the page or from the toolbar popup.
4. Your guest opens the link. On first use, Wogether opens setup with the server address filled in. They select **Verify and save** and approve the server to join. Later invitations from the saved server open the video directly. A protected invitation asks for the room password before opening the video. Guests can also paste an invite into the extension settings. Once the participants are ready, select **Play room** or use the player controls.
5. The host can add, replace, or remove a password under **Room settings**.
6. Use **Take a break** to pause now, in a few minutes, or when someone starts it. Pick a preset length, enter 1–120 minutes, or choose **Open-ended**. Optional details stay in the room panel. The planner and the host can start a planned break early, cancel it, or end an active break with **Break’s over**. Tap an emoji in the room panel to show it in a random position for everyone. Tap it repeatedly to send several. The row shows your five most used emojis, or a default five until you use some, and the smiley button opens more.
7. When the host server has [LiveKit configured](docs/self-hosting.md#voice-and-video), select **Voice and video** in the room panel. Join with your microphone and camera off, then turn on the devices you want to use.
8. The extension follows your browser language when it supports it: English, Turkish, Spanish, Portuguese, Russian, German, Italian, Chinese (Simplified), Korean, or Japanese. Otherwise it uses English. Any participant can choose another language under **Room settings** or in the extension settings. The choice applies only to that browser.

Store installations update automatically. An extension loaded in developer mode doesn't. Load the new package and reload it in the browser. [Store releases and updates](docs/development.md#store-releases-and-updates)

For Firefox, build with `npm run zip:firefox` and temporarily load `extension/.output/firefox-mv3/manifest.json` through `about:debugging#/runtime/this-firefox`. A normal Firefox installation requires an add-on signed by Mozilla. Once Firefox Add-ons credentials are configured, CI submits each release for review and signing. See [Development and browser installation](docs/development.md).

Loopback addresses are for testing on a single device. Participants on different devices need an HTTPS server that each device can reach. See [Self-hosting](docs/self-hosting.md).

## Server administration

The server installer's setup wizard asks for an administrator username and password and saves them in `.env` as `WATCH_ADMIN_USERNAME` and `WATCH_ADMIN_PASSWORD`. Open `/admin` on your room server and sign in. The dashboard shows active rooms, participant IP addresses, viewing history, and playback duration. Operators can manage rooms, passwords, IP bans, and server defaults. [Administration and proxy setup](docs/self-hosting.md#administration)

## Guides

- [Architecture and playback synchronization](docs/architecture.md)
- [WebSocket protocol](docs/protocol.md)
- [Media adapter development](docs/media-adapters.md)
- [Manual test matrix and troubleshooting](docs/testing.md)
- [Privacy policy](docs/privacy.md) and [store listings](docs/store-listing.md)
- [Security policy](SECURITY.md) and [contribution guide](CONTRIBUTING.md)

Netflix’s and Disney+’s playback interfaces are undocumented. Validate supported surfaces in signed-in accounts before depending on them. Live YouTube playback and platform variants can have different constraints. The test guide records the scope of verified behavior. [Netflix terms](https://help.netflix.com/legal/termsofuse) · [YouTube terms](https://www.youtube.com/t/terms) · [Disney+ terms](https://www.disneyplus.com/welcome/subscriber-agreement)
