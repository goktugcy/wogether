# Security policy

This project handles bearer invitation links, short-lived guest credentials, and room chat. If you find a security issue, contact the repository maintainer privately and include the affected version and impact. Use GitHub private vulnerability reporting once the repository enables it. Omit invitation links, chat contents, and session credentials from public reports.

Deploy over HTTPS, keep dependencies current, and restrict the backend’s public ingress through a reverse proxy as appropriate. Configure `WATCH_EXTENSION_ORIGINS` when the install origins are known. Rotate an exposed invitation through room settings. Alert the operator if SQLite storage or the application key is exposed.

The extension scope covers normal playback controls. It does not handle streaming account credentials, cookies, DRM keys, or media streams. See [Privacy](docs/privacy.md).
