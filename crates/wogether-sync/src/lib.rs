use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const ENGINE_VERSION: u8 = 2;
pub const LEGACY_START_MS: u64 = 325;
pub const TIMING_TTL_MS: u64 = 20_000;
pub const HEALTH_TTL_MS: u64 = 4_000;
pub const HEALTH_INTERVAL_MS: u64 = 500;
pub const RISK_CONFIRM_MS: u64 = 750;
pub const STALL_CONFIRM_MS: u64 = 2_000;
pub const HOLD_MS: u64 = 8_000;
pub const HOLD_COOLDOWN_MS: u64 = 20_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {
    Strict,
    Adaptive,
    Continuous,
}

impl SyncMode {
    pub fn can_play(self, ready: usize, required: usize, moving: bool, held: bool) -> bool {
        match self {
            Self::Strict => ready > 0 && ready == required,
            Self::Adaptive => !held && (ready > 0 || moving),
            Self::Continuous => ready > 0 || moving,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SyncCapabilities {
    pub precise_position_read: bool,
    pub precise_seek: bool,
    pub playback_rate_control: bool,
    pub buffer_metrics: bool,
    pub frame_metrics: bool,
    pub scheduled_playback: bool,
    pub playback_state_observation: bool,
    pub advertisement_detection: bool,
    pub remote_control_only: bool,
}

impl SyncCapabilities {
    pub fn valid(self) -> bool {
        !(self.remote_control_only
            && (self.precise_position_read
                || self.precise_seek
                || self.buffer_metrics
                || self.frame_metrics
                || self.playback_rate_control))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SyncTiming {
    pub rtt_ms: u16,
    pub jitter_ms: u16,
    pub uncertainty_ms: u16,
    pub command_ms: u16,
    pub hidden: bool,
}

impl SyncTiming {
    pub fn valid(self) -> bool {
        self.rtt_ms <= 4_000 && self.jitter_ms <= 1_000 && self.uncertainty_ms <= 4_000 && self.command_ms <= 2_000
    }

    fn budget(self, late_ms: u16) -> u64 {
        120 + u64::from(self.rtt_ms.min(900)) / 2
            + u64::from(self.jitter_ms.min(200))
            + u64::from(self.uncertainty_ms.min(400))
            + u64::from(self.command_ms.min(275))
            + u64::from(late_ms.min(200)) / 2
            + if self.hidden { 150 } else { 0 }
    }
}

pub fn start_delay(samples: &mut [(SyncTiming, u16)], has_legacy: bool) -> u64 {
    if samples.is_empty() {
        return LEGACY_START_MS;
    }
    samples.sort_unstable_by_key(|(timing, late)| timing.budget(*late));
    let index = (samples.len() * 3).div_ceil(4) - 1;
    let floor = if has_legacy { LEGACY_START_MS } else { 200 };
    samples[index].0.budget(samples[index].1).clamp(floor, 1_200)
}

pub fn fresh(now: u64, observed: u64, maximum_age: u64) -> bool {
    observed <= now.saturating_add(500) && now.saturating_sub(observed) <= maximum_age
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_delay_accounts_for_quality_with_legacy_floor_and_bounded_outliers() {
        let fast = SyncTiming {
            rtt_ms: 30,
            jitter_ms: 5,
            uncertainty_ms: 20,
            command_ms: 20,
            hidden: false,
        };
        let slow = SyncTiming {
            rtt_ms: 600,
            jitter_ms: 100,
            uncertainty_ms: 350,
            command_ms: 250,
            hidden: true,
        };
        assert_eq!(start_delay(&mut [], false), 325);
        assert_eq!(start_delay(&mut [(fast, 0)], false), 200);
        assert_eq!(start_delay(&mut [(fast, 0)], true), 325);
        assert_eq!(start_delay(&mut [(fast, 0), (slow, 100)], false), 1_200);
        assert_eq!(
            start_delay(&mut [(fast, 0), (fast, 0), (fast, 0), (slow, 100)], false),
            200
        );
        assert_eq!(start_delay(&mut [(slow, 200)], false), 1_200);
    }

    #[test]
    fn policies_keep_an_active_timeline_and_reject_expired_observations() {
        assert!(!SyncMode::Strict.can_play(1, 2, true, false));
        assert!(SyncMode::Adaptive.can_play(1, 2, true, false));
        assert!(!SyncMode::Adaptive.can_play(1, 2, true, true));
        assert!(SyncMode::Continuous.can_play(0, 2, true, true));
        assert!(!SyncMode::Continuous.can_play(0, 2, false, false));
        assert!(fresh(5000, 5500, 1000));
        assert!(!fresh(5000, 5501, 1000));
        assert!(!fresh(5000, 3999, 1000));
    }
}
