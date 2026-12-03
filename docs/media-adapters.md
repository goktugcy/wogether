# Media adapters

Implement `MediaAdapter` in the extension and supply canonical platform IDs. A sample includes the platform and media identifier, readiness, pause state, position, duration, rate, and rate-adjustment capability. Each adapter owns native player discovery, event subscriptions, operations, and cleanup. The same synchronization engine drives the adapters.

The base adapter listens for native playback and readiness events. It rebinds listeners when the video element is replaced. A platform adapter can supply additional conditions, such as advertisement mode. Advertisements suspend synchronization for that participant, and the adapter leaves their timeline alone.

## Netflix

Netflix integration checks multiple DOM anchors for browse cards, previews, details, and the playback area. It uses the canonical Netflix title or episode ID when available. Commercial playback uses a capability-checked main-world bridge to the native player when present. An isolated HTML video fallback handles ordinary playback operations. That bridge contains no authentication data, player content, keys, or room credentials. The player interface and page selectors can change independently of this project.

## YouTube

The adapter controls the video element within the native `#movie_player` container. It uses the canonical `v` query parameter. Advertisement states detectable from the native player DOM are treated as temporary blockers. Live streams are excluded. On a recognized host navigation, the new video is proposed to the room. Browsers that fullscreen the video element itself can prevent an overlay; the panel is restored on exit.

When adding or updating selectors, test signed-in and signed-out variants where applicable. Test dynamic navigation, player replacement, fullscreen, ad transitions, and player errors.
