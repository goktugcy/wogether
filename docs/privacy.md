# Privacy

The privacy policy is published at `https://wogether.live/privacy/`. Every Wogether server also serves it at `/privacy`. The source is [resources/views/privacy.html](../resources/views/privacy.html), and the website keeps a copy in `src/pages/privacy.astro`. Change both together and give them a new effective date.

Wogether is self-hosted. The extension ships without a room server. It connects only to the server the user enters or an invitation names, and only after the user grants access to it. The developer runs no public server, and neither the extension nor the server software sends anything to the developer. Each server's operator is responsible for its data. A default server, or any reporting to the developer, would make the policy, the notice, and the store answers wrong. Don't add either without rewriting them first.

The policy, the extension's privacy notice, `data_collection_permissions` in [extension/wxt.config.ts](../extension/wxt.config.ts), and the answers in [Store listings](store-listing.md#privacy-disclosures) must describe the same behavior. When the extension starts sending something new, or the party responsible for the data changes, update all four. Then raise `privacyNoticeVersion` in [extension/storage.ts](../extension/storage.ts) so that everyone agrees again.

## Consent in the extension

After installation, the extension opens its settings page, which shows only the privacy notice until the user selects **Agree and continue**. The notice says that Wogether has no server of its own and that the operator of the chosen server is responsible for the data. After agreement, the user enters a room server address or follows an invitation. Until then, the extension contacts no server. The toolbar popup also shows only a link to the settings until the user agrees. The background script checks for agreement before it creates or resumes a room, and the settings page checks it before it verifies a server or follows an invitation.

**Withdraw consent** in the settings deletes the agreement. Every open room tab then sends `leave`, and the extension stops contacting servers until the user agrees again. The notice and settings strings are in all ten `messages.json` catalogs.

## Data inventory

| Data | Where it is kept | How long | Who can see it |
| --- | --- | --- | --- |
| Server address, display name, preset avatar selection, language, diagnostics setting, emoji usage counts, privacy agreement | Extension local storage | Until the user clears it or removes the extension | The user |
| Room credential and room ID for a tab | Extension session storage | Until the tab or browser closes | The user |
| Display names, preset avatar identifiers, IP addresses, room credential hashes (SHA-256), invitation hash, room password hash (bcrypt), playback, break plan and notes | Server memory and `watch_room_checkpoints`, rewritten every 4 seconds | Until the room closes | Room members see names, avatars, and break notes. The operator sees names and IP addresses in the admin panel. |
| Closed room history: platform, video IDs, settings, times, close reason, durations, anonymous participant entries | `watch_room_history` | `history_retention_days`, 30 by default, 1–365 | The operator |
| Chat, at most 40 messages per room | Server memory only | `chat_retention_seconds`, 900 by default, 60–3600; also cleared when the room closes or the server restarts | Room members |
| Typing status, emoji reactions | Not stored | Forwarded and discarded | Room members |
| Rate limit counters keyed by IP address | Server memory (`CACHE_STORE=memory` in the Docker image) | About one minute | Nobody |
| IP bans: address, reason, time | `watch_ip_bans` | Until the operator removes the ban | The operator |
| Request logs: method, path without query string, status, duration | Standard error, JSON in Docker | Docker's log settings | The operator |
| Aggregate counters: rooms, connections, socket errors, reconnects, buffering events | Server memory, `/api/watch` | Until restart | Anyone |
| Player capability flags, estimated connection and start timing, tab visibility, and coarse buffer risk | Room server memory | Replaced as estimates update, discarded on disconnect or room end | Room server |
| Raw playable ranges, frame measurements, buffer model, and playback correction diagnostics | Watch tab memory | Until the watch tab or room session ends | The user |

When a room closes, the server removes participant names and IP addresses from its history entry. On startup, it also clears them from closed rooms that earlier versions recorded. The admin panel shows these entries as "Anonim katılımcı". It never shows chat, typing status, reactions, break notes, passwords, credentials, or call media.

The extension no longer reports playback drift. The server still accepts `drift` from older extensions and adds it only to an aggregate counter.

## Running a server

The operator of a server decides who uses it and is responsible for its data. The `/privacy` page describes the software's defaults and sends people to the operator, but it doesn't name you. Where data protection law applies, such as the GDPR or the KVKK, give the people who use your server your own notice with your name and contact details, and describe any changes to retention, logging, backups, or the call service.

These practices keep a server in line with the policy:

- Choose **Oda geçmişi saklama** and **Sohbet saklama** in the admin panel's **Sunucu ayarları**, and state them in your notice.
- Don't add proxy access logs, and don't raise `WATCH_LOG_LEVEL` above `info` in production. If you do, tell your users.
- If you keep backups or VPS snapshots, replace them on a schedule, because they contain the checkpoints of rooms that were open at the time.
- Ban IP addresses only to stop abuse, and remove bans you no longer need.

A server you run for store reviewers makes you its operator. Turn off **Yeni oda oluşturma**, or stop the server, while no review is pending.

### Answering privacy requests

Answer within the time the law sets, such as one month under the GDPR or 30 days under the KVKK. Wogether has no accounts, so ask for the room or invitation link, the approximate time, the display name, and the IP address the person used.

- **Open room:** open the room in the admin panel, or search **Odalar** by IP address. You can show the person what is stored and remove them from the room. Their name and IP address are deleted when the room closes, or right away if you close the room.
- **Closed room:** the history holds no names or IP addresses, so nothing can be linked to the person. Say so in your answer.
- **IP ban:** find the address under **IP engelleri**. Remove the ban if it is no longer needed, or explain why it stays.
- **Call data:** the LiveKit service keeps its own logs. Check them, or forward the request if a provider runs it.

## The developer's contact address

`privacy@wogether.live` answers questions about the extension, the server software, and the policy. The developer has no access to other people's servers. Send requests about a server's data to its operator.
