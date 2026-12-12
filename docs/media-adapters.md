# Media adapters

Implement `MediaAdapter` in the extension and supply canonical platform IDs. A sample includes the platform and media identifier, readiness, pause state, position, duration, rate, and rate-adjustment capability. Each adapter owns native player discovery, event subscriptions, operations, and cleanup. The same synchronization engine drives the adapters.

Treat contiguous playable seconds, ready state, seek and player events, frame submissions, and dropped frame counters as optional observations. A missing time range is unknown. A known gap in otherwise reported ranges has zero contiguous media. YouTube and Netflix use native observations where exposed. Netflix keeps its rate-control restriction. Disney+ reports the page player's canonical position and seek capability and excludes native buffer and frame positions because they belong to a different timeline. Polling requests at most one pending video frame callback, only during active visible playback. A compositor observation can refine position or measure start delay. Reported position progression is the fallback.

The base adapter listens for native playback and readiness events. It rebinds listeners when the video element is replaced. A platform adapter can supply additional conditions, such as advertisement mode. Advertisements suspend synchronization for that participant, and the adapter leaves their timeline alone.

## Netflix

Netflix integration checks multiple DOM anchors for browse cards, previews, details, and the playback area. It uses the canonical Netflix title or episode ID when available. Commercial playback uses a capability-checked main-world bridge to the native player when present. An isolated HTML video fallback handles ordinary playback operations. That bridge contains no authentication data, player content, keys, or room credentials. The player interface and page selectors can change independently of this project.

## YouTube

The adapter controls the video element within the native `#movie_player` container. It uses the canonical `v` query parameter. Advertisement states detectable from the native player DOM are treated as temporary blockers. Live streams are excluded. On a recognized host navigation, the new video is proposed to the room. Browsers that fullscreen the video element itself can prevent an overlay; the panel is restored on exit.

## Disney+

Disney+ plays through Media Source Extensions. Its video element's clock restarts at every seek and reports no length, and setting the element's position moves only within the loaded stretch. The adapter reads the position and length from the `disney-web-player` element through a main-world bridge, and plays, pauses, and seeks through that element's `mediaPlayer`. It still listens to the loaded video element, found through open shadow roots, for playback and readiness events. A seek doesn't move the video clock, so a jump of more than 1.5 seconds in the player's position counts as a seek. The canonical ID is the UUID in `/play/<id>`, with or without a region prefix. On a title's details, the **Wogether** button follows the last Disney+ action in `details-featured-actions`, so actions that other extensions append stay after it, and it opens the ID from the **Play** link. In the player, the Wogether logo sits in the upper-right corner. Advertisements on the ad-supported plan aren't detected yet. The player interface is undocumented and can change independently of this project.

When adding or updating selectors, test signed-in and signed-out variants where applicable. Test dynamic navigation, player replacement, fullscreen, ad transitions, and player errors.
