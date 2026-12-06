# Changelog

## Unreleased

- Add the `wogether` server command to check status, update, restart, follow logs, and uninstall. The installation directory also includes `uninstall.sh`.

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
