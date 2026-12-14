# Changelog

## Unreleased

## 2.1.0

- Show a localized chat notice when a participant leaves or loses their connection.
- Open diagnostics and participants from toolbar icons beside room settings.
- Keep the chat draft and caret in place when the video player takes focus or is rebuilt.
- Enlarge chat avatars and make sender names, timestamps, and message bubbles easier to read.
- Allow participants to dismiss stale playback command notices.
- Measure start delay when playback begins and display buffered video in seconds. Check playback progress before treating delayed frame callbacks as buffering.

## 2.0.0

- Add Wogether Sync Engine 2.0 with buffer-risk detection, network-aware scheduled playback, and automatic realignment after interruptions.
- Let hosts choose Strict, Adaptive, or Continuous Sync. Existing rooms keep their current policy.
- Show synchronization status and optional diagnostics in the room panel. The new privacy notice describes the temporary signals shared with the room server.
- Show a color-coded connection signal in the room header and an icon while playback is syncing. Keep playback states visible as text.
- Put connection and playback measurements in a collapsible diagnostics card.
- Keep the room sidebar and player aligned when the viewport changes or Netflix rebuilds its video and controls.
- Change your display name and pick an emoji-style avatar in room settings. The profile updates open rooms in real time and is saved for future rooms.
- Add five Quby sticker avatars, including sunglasses, popcorn, a heart, a sleeping cap, and a party hat.
- Stop submitting releases to the Chrome Web Store from CI. Upload the Chrome package from each GitHub Release by hand.

## 0.2.10

- Support Disney+. Select **Wogether** after a title's actions, beside **Play**, or the Wogether logo in the upper-right corner of the player to open a room. Wogether reads the position from the Disney+ player and seeks through it, because the page's video clock restarts at every seek. After the update, the browser asks you to allow access to www.disneyplus.com. Room servers accept Disney+ rooms from this version on.
- Build an Opera package. `npm run zip:opera` writes `wogether-extension-<version>-opera.zip`, and each GitHub Release includes it. It matches the Chrome package for now, and Opera-specific fixes can go behind `import.meta.env.OPERA`.

## 0.2.9

- Make Wogether fully self-hosted. The extension no longer uses watch.wogether.live by default or has access to it. It connects only to the server you enter in settings or an invitation names. If you used the default server, enter your own server's address in settings.
- Rewrite the privacy notice and policy for self-hosting. The operator of each server is responsible for its data, and nothing is sent to the developer. Everyone sees the updated notice once and agrees again.
- Explain in the settings that Wogether needs a room server, in place of **Use hosted server**.
- Open a popup from the toolbar icon. It changes the room server, joins a room from an invitation link, shows or hides the room panel, and opens the settings. It also links to the developer's Buy Me a Coffee page.

## 0.2.8

- Show a privacy notice after installation, in all 10 languages. Wogether contacts no room server until you select **Agree and continue**. The settings page links to the privacy policy, explains how to ask for access or deletion, and offers **Withdraw consent**, which leaves your open rooms.
- Keep participant names and IP addresses only while a room is open. Closed room history keeps anonymous entries, and the server clears names and addresses from rooms that earlier versions recorded.
- Stop reporting playback drift from the extension. Servers still accept it from older versions.
- Declare the Firefox data categories for authentication, location (IP address), and website content.
- Rewrite the privacy policy for the official and self-hosted servers, with retention, GDPR and KVKK rights, and the Chrome Web Store Limited Use statement.

## 0.2.7

- Use the room server at `https://watch.wogether.live` by default, so new installations open rooms without setup. Any other server can still be chosen in settings, and **Use hosted server** switches back.
- Update the server automatically. Every hour, it installs a newer GitHub release while no one is connected. `wogether --auto-update off` or the installer's `--no-auto-update` keeps updates manual. `wogether --update --idle` runs the same check by hand.

## 0.2.6

- Serve the privacy policy at `/privacy` on every Wogether server, for store listings.
- Prepare the store listings: platform-neutral descriptions in 10 languages, new icons from the Wogether icon set, listing images, permission justifications, and reviewer notes. `npm run store:assets` regenerates the images.
- Set the Firefox add-on ID to `extension@wogether.live` and the homepage to wogether.live. Chrome and Edge packages no longer include Firefox-only manifest settings.

## 0.2.5

- Keep keystrokes in the room panel away from Netflix and YouTube shortcuts. Typing a message no longer pauses the video, switches to fullscreen, or seeks, and Enter sends the message.
- Send any emoji to the screen from the emoji box. The reaction row shows your five most used emojis, or a default five. The server accepts any single emoji, and older extensions still show the original six.
- Show why calls are unavailable in a tooltip on the camera button instead of below the message field.

## 0.2.4

- Keep a participant's seek forward instead of snapping back to the previous room position or the start while the server confirms it. Readiness changes no longer reject play, pause, or seek requests.
- Move joining participants to the live room position once the server clock is known. Late Netflix seeks no longer pull the whole room back.
- Show seeks in the room chat, such as "Guest moved playback from 12:04 to 45:30."

## 0.2.3

- Add the `wogether` server command to check status, update, restart, follow logs, and uninstall. The installation directory also includes `uninstall.sh`.
- Ask for the administrator username and password in the server installer's setup wizard. The admin panel signs in with both.
- Let the break planner cancel a planned break or end it with **Break’s over**. Breaks accept custom lengths and delays of 1–120 minutes. The room settings dialog closes normally during a break.
- Show the extension in English, Turkish, Spanish, Portuguese, Russian, German, Italian, Simplified Chinese, Korean, or Japanese. Each participant can choose a language in settings.
- Submit extension releases to the Chrome Web Store, Microsoft Edge Add-ons, and Firefox Add-ons when their credentials are configured. An update waits until no tab is in a room and then restores the room script in open Netflix and YouTube tabs.

## 0.2.2

- Wait for saved settings before accepting edits to the room server or display name.
- Restore the Wogether logo when Netflix shows or recreates its player controls. The logo toggles the room panel without shifting Netflix's controls.
- Make the room panel more compact with icon controls for playback, invitations, breaks, settings, chat, and calls.
- Add invitation sharing through X, WhatsApp, Facebook, and email, with a checkmark on the copy button.

## 0.2.0 and earlier

- Private Netflix and YouTube rooms with invitations, guest participants, and settings.
- Server-authoritative playback, buffering coordination, reconciliation, chat, and presence.
- Self-hosted Laravel Rust service, SQLite recovery, and Chromium and Firefox package builds.
- Automated WebSocket, extension logic, and Chromium tests with an opt-in real YouTube check.
