# Security policy

## Supported versions

Security fixes go into the latest release of the extension and the server. Store installations and servers with automatic updates enabled receive them without any action.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open the repository's **Security** tab and select **Report a vulnerability**. If you can't use GitHub, email privacy@wogether.live with "Security" in the subject.

Include the affected version, the steps to reproduce, and the impact. Leave invitation links, room credentials, chat contents, IP addresses, and other personal data out of the report. Use placeholders instead. Don't open public issues for vulnerabilities, and don't test against rooms or data that belong to other people.

You'll get a reply as soon as possible, usually within a week. Once a fix is released, the advisory credits you unless you prefer otherwise.

## Scope

In scope: the browser extension, the room server software, the administration panel, and the installer and update scripts. Out of scope: Netflix, YouTube, Disney+, and other streaming services, the servers that people run with Wogether, and LiveKit itself. Wogether has no public server. Report a problem with someone's server to its operator, unless the problem is in the Wogether software.

## How Wogether protects data

- The extension connects to room servers only over HTTPS and secure WebSockets. Plain HTTP is accepted only for loopback addresses during development. The default proxy enables HTTP Strict Transport Security.
- The server accepts room connections only from Wogether extension origins that use the Wogether WebSocket subprotocol.
- Room credentials and invitation tokens are random 256-bit values. The server stores only their SHA-256 hashes. Room passwords are stored as bcrypt hashes, and password attempts are rate limited.
- The administration panel requires an operator password of 16 to 72 bytes, limits login attempts, and protects its forms against cross-site request forgery. It never shows chat, room passwords, or credentials.
- Request logs record no IP addresses, query strings, chat, credentials, or invitation tokens.
- Participant names and IP addresses are removed when a room closes. Chat stays in memory only.
- LiveKit join credentials are scoped to one room and one participant and expire after 75 seconds.

See [Privacy](docs/privacy.md) for the full data inventory.

## Operating a server

Deploy over HTTPS, keep the server updated, and expose the backend only through the reverse proxy. Set `WATCH_EXTENSION_ORIGINS` when the extension origins are known. Use a long, unique admin password. To revoke an exposed invitation, issue a new one in the room settings. If the SQLite data or the application key is exposed, rotate the admin password and the application key, and tell the affected users as the law requires.

The extension works only with normal playback controls. It never handles streaming account credentials, cookies, DRM keys, or media streams.
