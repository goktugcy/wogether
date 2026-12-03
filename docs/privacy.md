# Privacy policy draft

This draft describes the extension and the reference self-hosted server. Independent operators must describe their own retention and network logging before offering a public service.

When you join or create a room, the extension sends your chosen display name, the canonical ID of the room video, a random room credential, and playback and presence signals to your selected server. Room messages, break details, and emoji reactions go to the same server and other room participants. Your server may see your network address. Chat remains in memory, is limited to the most recent 40 messages per room, and expires after the configured retention period or a server restart. SQLite stores a temporary room checkpoint with names, hashed room credentials, and the current break plan if there is one. Reactions disappear from the screen after a few seconds. Rooms age out automatically.

Browser storage holds your server preference, display name, diagnostics choice, and an active guest credential for the current tab session. Wogether uses filtered browser navigation events to recognize room invitation URLs when they open in a tab. It keeps no navigation log and requests separate permission before contacting the invitation server. Streaming account credentials, account cookies, and video data are outside the room service. Diagnostics contain timing and state without chat text.

If you configure a hosted server, its operator receives the same room data. To end participation, leave a room or close it if you are the host. To remove local preferences, clear the extension’s data or uninstall it. Owner and contact details should be filled by the publisher before distribution.
