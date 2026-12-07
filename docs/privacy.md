# Privacy

The privacy policy is published at `https://wogether.live/privacy/`. Every Wogether server also serves it at `/privacy`. The source is [resources/views/privacy.html](../resources/views/privacy.html), and the website keeps a copy in `src/pages/privacy.astro`. Change both together and give them a new effective date.

The policy, the extension's privacy notice, `data_collection_permissions` in [extension/wxt.config.ts](../extension/wxt.config.ts), and the answers in [Store listings](store-listing.md#privacy-disclosures) must describe the same behavior. When the extension starts sending something new, update all four. Then raise `privacyNoticeVersion` in [extension/storage.ts](../extension/storage.ts) so that everyone agrees again.

## Consent in the extension

After installation, the extension opens its settings page, which shows only the privacy notice until the user selects **Agree and continue**. The background script checks for that agreement before it creates or resumes a room, and the settings page checks it before it verifies a server or follows an invitation. Without agreement, the extension makes no network requests to room servers.

**Withdraw consent** in the settings deletes the agreement. Every open room tab then sends `leave`, and the extension stops contacting servers until the user agrees again. The notice and settings strings are in all ten `messages.json` catalogs.

## Data inventory

| Data | Where it is kept | How long | Who can see it |
| --- | --- | --- | --- |
| Server address, display name, language, diagnostics setting, emoji usage counts, privacy agreement | Extension local storage | Until the user clears it or removes the extension | The user |
| Room credential and room ID for a tab | Extension session storage | Until the tab or browser closes | The user |
| Display names, IP addresses, room credential hashes (SHA-256), invitation hash, room password hash (bcrypt), playback, break plan and notes | Server memory and `watch_room_checkpoints`, rewritten every 4 seconds | Until the room closes | Room members see names and break notes. The operator sees names and IP addresses in the admin panel. |
| Closed room history: platform, video IDs, settings, times, close reason, durations, anonymous participant entries | `watch_room_history` | `history_retention_days`, 30 by default, 1–365 | The operator |
| Chat, at most 40 messages per room | Server memory only | `chat_retention_seconds`, 900 by default, 60–3600; also cleared when the room closes or the server restarts | Room members |
| Typing status, emoji reactions | Not stored | Forwarded and discarded | Room members |
| Rate limit counters keyed by IP address | Server memory (`CACHE_STORE=memory` in the Docker image) | About one minute | Nobody |
| IP bans: address, reason, time | `watch_ip_bans` | Until the operator removes the ban | The operator |
| Request logs: method, path without query string, status, duration | Standard error, JSON in Docker | Docker's log settings | The operator |
| Aggregate counters: rooms, connections, socket errors, reconnects, buffering events | Server memory, `/api/watch` | Until restart | Anyone |

When a room closes, the server removes participant names and IP addresses from its history entry. On startup, it also clears them from closed rooms that earlier versions recorded. The admin panel shows these entries as "Anonim katılımcı". It never shows chat, typing status, reactions, break notes, passwords, credentials, or call media.

The extension no longer reports playback drift. The server still accepts `drift` from older extensions and adds it only to an aggregate counter.

## Operating the official server

These practices keep the policy accurate for watch.wogether.live:

- In the admin panel's **Sunucu ayarları**, keep **Oda geçmişi saklama** at 30 days and **Sohbet saklama** at 900 seconds or less, or update the policy first.
- Don't add proxy access logs, and don't raise `WATCH_LOG_LEVEL` above `info` in production.
- If you keep backups or VPS snapshots, replace them on a schedule, because they contain the checkpoints of rooms that were open at the time.
- Ban IP addresses only to stop abuse, and remove bans you no longer need.

### Answering privacy requests

Requests to `privacy@wogether.live` should arrive within 30 days. Wogether has no accounts, so ask for the room or invitation link, the approximate time, the display name, and the IP address the person used.

- **Open room:** open the room in the admin panel, or search **Odalar** by IP address. You can show the person what is stored and remove them from the room. Their name and IP address are deleted when the room closes, or right away if you close the room.
- **Closed room:** the history holds no names or IP addresses, so nothing can be linked to the person. Say so in your answer.
- **IP ban:** find the address under **IP engelleri**. Remove the ban if it is no longer needed, or explain why it stays.
- **Call data:** the LiveKit service keeps its own logs. Check them, or forward the request if a provider runs it.

## Self-hosted servers

The operator of a self-hosted server is responsible for its data. The `/privacy` page describes the official server and names its contact address. Publish your own policy with your contact details, or change `resources/views/privacy.html` and build the server yourself. Describe any changes to retention, logging, backups, or the call service.
