# Wogether Sync Engine 2.0

## Architecture

The server remains authoritative for membership, canonical media, playback intent, revision, position, and start time. The Rust workspace crate `wogether-sync` contains the deterministic readiness policy, bounded scheduling, timestamp rules, and capability and timing contracts. The room coordinator applies these rules alongside ordinary play, seek, break, and membership operations. It uses the existing in-memory room map, one-second transition tick, bounded WebSocket outboxes, and SQLite checkpoints.

The extension splits socket and player responsibilities. The background worker authenticates, exchanges clock samples, and reconnects. The content script feeds observations from the player adapter into the browser engine. The synchronizer applies its decisions through the adapter. React receives status changes and optional throttled diagnostics.

```mermaid
flowchart LR
    Player["Netflix, YouTube, or Disney+ player"] <--> Adapter["Content script adapter"]
    Adapter <--> Browser["Synchronization and buffer model"]
    Browser --> Panel["Room status and local diagnostics"]
    Browser <--> Worker["Extension background connection and clock"]
    Worker <-->|"Authenticated WebSocket v1"| Room["Rust room coordinator"]
    Room --> Core["Rust scheduling and readiness policy"]
    Room --> Checkpoint["SQLite room checkpoints"]
```

Browser observation models are implemented in TypeScript and run alongside DOM operations. The Rust crate has no dependency on Laravel, Axum, Tokio, or browser APIs. Keeping the browser algorithms in their existing runtime avoids a new CSP, startup dependency, and JavaScript boundary. A WASM implementation and a same-device WASM comparison were outside this release's validation. Native clients can use the Rust contracts and coordinator policy. Native client clock, buffer, and correction implementations remain future work.

## Mode behavior

| Mode | Starting playback | During interruption |
| --- | --- | --- |
| Strict | Waits for all required player participants | A readiness loss or disconnection can block the room. The room schedules a restart when all required players are ready |
| Adaptive | Starts when a required player is ready | Brief stalls stay local. Two accepted risk observations separated by at least 750 ms, a stall of at least two seconds, or sustained host disconnection can initiate a hold |
| Continuous | Starts when a required player is ready | Once active, the timeline continues through individual readiness losses. A returning player aligns to current room time |

Room hosts select the mode in room settings. Older strict rooms map to Strict and older non-strict rooms map to Continuous. The server preserves a selected mode in checkpoints. A remote-control-only participant does not count toward required video readiness. Explicit pause, seek, break, and host permissions remain authoritative in every mode.

Adaptive holds have an eight-second deadline and can end sooner when the triggering participant recovers. The regular transition tick can observe the deadline up to one second later. The room has a 20-second interval between holds, and the same member can trigger at most one hold per minute. Recovery needs at least one ready player to start a new timeline. Strict intentionally trusts its required participants' readiness and can remain blocked while a member reports they cannot play. The room host can inspect and remove an unavailable participant.

## Buffer prediction

The browser observes contiguous buffered media, media progress, playback rate, ready state, seeking, frame presentation where available, ad state, and visibility. Waiting and stalled events prompt readiness checks. Buffer availability and media progress describe delivery health. WebSocket RTT describes room transport.

The model keeps up to five estimates of replenishment, computed from the change in playable buffer plus consumed media. It uses median replenishment, median absolute deviation, and smoothed actual consumption. A prediction is possible when estimated consumption exceeds replenishment. The model estimates the exhaustion time as contiguous seconds ahead divided by the net depletion rate. It needs three successive high-confidence observations in the five-second lookahead before emitting risk. It resets on jumps, large sampling gaps, seeking, visibility changes, and absent telemetry. Fully buffered media at its natural end remains healthy. A paused recovering player uses observed buffer growth to judge readiness, with a bounded local wait.

The browser raises observation frequency when risk or active recovery warrants it. It suppresses acceleration when the buffer is at risk. Adaptive can request room coordination from coarse confirmed risk. Strict keeps readiness-based room behavior. Continuous confines intervention to the affected client.

## Clock and playback

Each ping has a correlation value. The worker keeps four outstanding pings and eight recent samples. It prefers low RTT, estimates uncertainty from half the best RTT and offset spread, and tracks jitter and bounded clock skew. Observations expire after 20 seconds. Reconnection clears old samples. The content script translates clock observations across extension contexts and asks for a fresh clock and authoritative state after wake signals or a long sampling gap. Large clock uncertainty widens the drift dead zone.

The server derives start lead from recent capable participants' RTT, jitter, uncertainty, command delay, foreground status, and recent acknowledged lateness. It selects the 75th-percentile budget and clamps it to 200–1,200 ms. Without reports, or when a legacy or unsampled ready participant needs a floor, the fallback is 325 ms. A capable visible client with a recent low-uncertainty estimate and two measured frame starts can dispatch up to 120 ms early. It sends at most one acknowledgement for the revision after observed playback progress. Late or missed acknowledgements only remove a timing input from subsequent starts.

Small deviations remain in a dead zone. Persistent deviations can apply a correction of up to 4% relative to the user's current rate, at most once per 900 ms. In steady playback, a seek requires sustained or large drift and a 4.5-second cooldown. The base thresholds are 1.5 seconds for rate-capable players and 600 ms for players without a usable rate adjustment. Explicit alignment uses a lower 220 ms threshold and a 1.75-second cooldown. Uncertainty raises thresholds. Ads, visibility changes, pauses, failures, media changes, and leaving release temporary rate changes. A capable player can use fresh compositor frame metadata. Other players use reported position and actual progression where available. The browser API describes submitted frames and does not guarantee a particular display instant. [Video frame callback](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)

## Recovery

```mermaid
stateDiagram-v2
    [*] --> Monitoring
    Monitoring --> Synchronized: observed progress near the room timeline
    Synchronized --> AtRisk: confirmed buffer depletion
    AtRisk --> Monitoring: replenishment stabilizes
    AtRisk --> Buffering: playback stalls
    AtRisk --> Recovering: Adaptive hold
    Buffering --> Recovering: player is ready again
    Recovering --> Realigning: revision or measured drift needs correction
    Realigning --> Synchronized: observed alignment
    Monitoring --> Degraded: clock confidence or player visibility is insufficient
    Degraded --> Monitoring: fresh clock and snapshot
    Synchronized --> Reconnecting: socket lost
    Reconnecting --> Recovering: authenticated snapshot
    Reconnecting --> Disconnected: retry budget exhausted or room expired
```

The browser cancels outdated scheduled work and associates play attempts, expected player events, and start acknowledgements with the authoritative revision. Correction-generated seeks are matched by position and expiry. A late expected play event reasserts a newer pause or active break. Rejoining uses the existing guest credential, recent history, and an authoritative snapshot. Reconnect uses jittered backoff and a bounded attempt count. Lost seek responses time out and stale seeks receive one retry with a fresh revision. An engine-originated action cannot turn a paused room into a playing room.

The existing origin and membership requirements, frame limits, socket quotas, and outbox backpressure cover both old and new commands. Health and start acknowledgements validate negotiated capabilities, revisions, numeric limits and freshness before affecting scheduling. Detailed frame and buffer observations stay in the watch tab. The chosen room server gets a risk flag, confidence and timing, in memory only. Netflix and Disney+ main-world bridges remain player-only. [Protocol](protocol.md) · [Privacy](privacy.md)

## Reproducing the measurements

The baseline uses commit `e3260e5`. Run these in the repository root.

```sh
cargo test --workspace --locked
npm test --prefix extension
SYNC_BENCH=1 npm test --prefix extension -- tests/sync-benchmark.test.ts
WATCH_LOAD_SECONDS=20 cargo test --locked --test watch_socket local_loopback_load -- --ignored --nocapture
WATCH_BROWSER_BENCH=1 npm run test:e2e --prefix extension -- -g 'steady playback renderer'
```

For a reproducible browser comparison, build the baseline extension in a separate checkout and point `WATCH_TEST_OUTPUT` to its absolute `extension/.output` directory. Set `WATCH_TEST_CONSENT_VERSION=2` for that fixture. The browser benchmark reads CDP renderer task time, script time, and final used JS heap over ten seconds of controlled playback. These counters cover the fixture and extension in the renderer. The load test covers a combined local backend and test-client process with 64 connections and 16 rooms. Execute the compiled test binary with the macOS `/usr/bin/time -l` for CPU time and peak RSS.

The simulation runs the baseline and current synchronizers against 24 identical deterministic scenarios. It uses RTTs of 10–500 ms, jitter of 0–100 ms, asymmetric one-way delays, FIFO delivery and a burst under constrained bandwidth, a 1.4-second player stall, and a rotating 1, 3, 10, or 30-second disconnection. It holds room lead time at 325 ms to isolate local client behavior. Drift is absolute error from the authoritative timeline sampled every 20 ms, excluding designated outage and stall intervals. Sustained drift measures the worst minimum across a one-second window. First alignment is the first playing sample within 150 ms of target. Recovery is time from the end of an interruption to a playing sample within 150 ms. Recovery percentiles use runs that reach that threshold.

| Simulated result | Baseline | Engine 2.0 |
| --- | ---: | ---: |
| Drift p50 / p95 / p99 | 230 / 1,571 / 2,444 ms | 34 / 482 / 664 ms |
| Favorable startup drift p50 / p95 / p99 | 15 / 15 / 15 ms | 15 / 35 / 35 ms |
| Largest sample / sustained drift | 31,798 / 1,029 ms | 2,023 / 669 ms |
| First playback progress p95 | 315 ms | 315 ms |
| First alignment p95 | 31,995 ms | 8,175 ms |
| Buffer recovery p95 | 41,740 ms | 240 ms |
| Connection recovery p95 | 6,160 ms | 0 ms |
| Recovered within scenario | 23/24 | 24/24 |
| Corrective seeks / rate writes | 124 / 182 | 24 / 66 |
| Client commands / JSON payload bytes | 71 / 10,604 | 240 / 51,282 |

The favorable subset covers initial uninterrupted playback at up to 50 ms RTT and 20 ms jitter. Its tail drift increased while staying below the 150 ms target. A connection recovery value of zero means the local player was already within the threshold when the connection was restored. The command totals include playback and health commands emitted by the synchronizer and exclude handshake, network headers, and fixture clock messages. A buffer replay identified one out of one predicted depletion with four seconds of lead and no false alarms in three non-stall traces with usable telemetry. Another stall with absent buffer metrics remained unpredicted. The traces are too few to estimate field precision or recall.

The Rust test `adaptive_replay_avoids_transient_room_pauses_and_bounds_a_sustained_hold` sends the same six scripted buffering intervals through each room policy. It defines transient as shorter than two seconds and counts time spent blocked. The legacy Strict policy produces six holds totaling 27.1 seconds, with four triggered by transients. Adaptive produces two holds totaling 11.2 seconds, with zero triggered by transients. Continuous produces zero holds. This is a policy comparison under controlled inputs.

| Local measurement | Baseline | Engine 2.0 |
| --- | ---: | ---: |
| Loopback chat deliveries/s | 70.5 | 70.5 |
| Loopback chat p50 / p95 / max | 2.75 / 6.35 / 12.70 ms | 2.58 / 9.01 / 10.43 ms |
| Combined CPU time over the 20-second load test | 0.68 s | 0.54 s |
| Combined peak RSS | 42.44 MiB | 41.98 MiB |
| Chromium fixture task / script time over ten seconds | 22 / 8 ms | 23 / 10 ms |
| Chromium fixture final used JS heap | 5.89 MiB | 6.12 MiB |

These are single-run measurements on the same macOS ARM64 workspace, not deployment estimates. The loopback test uses legacy clients to compare chat overhead with the same workload. The simulation shows the additional JSON traffic when clients negotiate the new engine. The background worker's separate CPU and long-run memory were not isolated.

## Validation and release boundaries

The controlled Chromium suite passed 21 tests, including room creation and invitation, ads, mode changes, seeking, guest reload, breaks, chat, permissions, privacy consent, the Netflix and Disney+ bridges, and an audio and video call through local LiveKit 1.14.0. Chrome, Edge, Firefox, and Opera packages built. The Edge and Opera packages passed the mode-change test when loaded in Chromium. The local Firefox 162 process exited during temporary test profile startup, before extension installation. The live public YouTube test passed on a retry after the first guest panel timed out. Two tabs differed by 231 ms soon after playback began and 301 ms four seconds later in that run. The [manual matrix](testing.md#manual-platform-matrix) covers signed-in Netflix and Disney+, longer live sessions, and device and network variations.

Docker instructions and Linux installation remain in [Self-hosting](self-hosting.md). The existing Linux AMD64 and ARM64 CI jobs are the build and installer checks for release candidates. The local Podman VM failed to start, so the Linux container and installer matrix remains a release check. Confirm the published privacy copy matches the updated server source and extension notice before distribution. The candidate release recommendation is **0.3.0**. See [Unreleased notes](../CHANGELOG.md#unreleased).

Future iOS and Android clients can reuse the Rust scheduling and readiness policy and use the generated protocol as the capability contract. A TV companion can declare remote-control-only capabilities and still receive authoritative play, pause, and break updates. Native bindings, permissions, discovery, and device integrations are separate work.
