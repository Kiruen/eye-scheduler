use serde::Serialize;
use std::time::{Duration, Instant};

pub const QUIET: Duration = Duration::from_secs(2);
pub const LIMIT: Duration = Duration::from_secs(12);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Watching,
    Candidate,
    Resting,
}

pub struct Engine {
    pub phase: Phase,
    pub demo: bool,
    pub reason: String,
    pub since: Instant,
    pub target: Option<isize>,
    pub rest_total: Duration,
    pub rests: u32,
}

impl Engine {
    pub fn new(now: Instant) -> Self {
        Self {
            phase: Phase::Watching,
            demo: true,
            reason: "等待明确的任务信号".into(),
            since: now,
            target: None,
            rest_total: Duration::ZERO,
            rests: 0,
        }
    }

    pub fn wait(&mut self, now: Instant, reason: &str, target: Option<isize>) {
        if self.phase == Phase::Watching {
            self.since = now;
            self.phase = Phase::Candidate;
            self.reason = reason.into();
            self.target = target;
        }
    }

    pub fn wake(&mut self, now: Instant, reason: &str) -> bool {
        let play = self.phase == Phase::Resting;
        if play {
            self.rest_total += now.duration_since(self.since);
        }
        self.phase = Phase::Watching;
        self.since = now;
        self.reason = reason.into();
        self.target = None;
        play
    }

    pub fn tick(&mut self, now: Instant, desktop_quiet: bool) -> Option<bool> {
        let elapsed = now.duration_since(self.since);
        match self.phase {
            Phase::Candidate if elapsed >= QUIET && desktop_quiet => {
                self.phase = Phase::Resting;
                self.since = now;
                self.rests += 1;
                Some(false)
            }
            Phase::Resting if elapsed >= LIMIT => Some(self.wake(now, "休息窗口超时")),
            _ => None,
        }
    }
}

pub fn codex_signal(line: &str) -> Result<Option<&'static str>, String> {
    let value: serde_json::Value = serde_json::from_str(line).map_err(|err| err.to_string())?;
    Ok(
        match value.get("method").and_then(|method| method.as_str()) {
            Some("turn/started") => Some("thinking"),
            Some("turn/completed") => Some("done"),
            Some(
                "item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval"
                | "item/permissions/requestApproval"
                | "item/tool/requestUserInput",
            ) => Some("approval"),
            _ => None,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidate_respects_debounce_and_requires_quiet() {
        let now = Instant::now();
        let mut engine = Engine::new(now);
        engine.wait(now, "compile", Some(42));
        assert_eq!(
            engine.tick(now + QUIET - Duration::from_millis(1), true),
            None
        );
        assert_eq!(engine.tick(now + QUIET, false), None);
        assert_eq!(engine.tick(now + QUIET, true), Some(false));
        assert!(engine.phase == Phase::Resting);
        assert_eq!(engine.target, Some(42));
    }

    #[test]
    fn timeout_wakes_once_and_accumulates_rest() {
        let now = Instant::now();
        let mut engine = Engine::new(now);
        engine.wait(now, "compile", None);
        engine.tick(now + QUIET, true);
        assert_eq!(engine.tick(now + QUIET + LIMIT, true), Some(true));
        assert!(!engine.wake(now + QUIET + LIMIT, "duplicate"));
        assert_eq!(engine.rest_total, LIMIT);
        assert_eq!(engine.rests, 1);
    }

    #[test]
    fn approval_during_candidate_cancels_without_sound() {
        let now = Instant::now();
        let mut engine = Engine::new(now);
        engine.wait(now, "waiting", None);
        assert!(!engine.wake(now, "approval"));
        assert_eq!(engine.tick(now + QUIET, true), None);
        assert_eq!(engine.rests, 0);
    }

    #[test]
    fn parses_supported_codex_events_and_rejects_malformed_json() {
        assert_eq!(
            codex_signal(r#"{"method":"turn/started"}"#),
            Ok(Some("thinking"))
        );
        assert_eq!(
            codex_signal(r#"{"method":"turn/completed"}"#),
            Ok(Some("done"))
        );
        assert_eq!(
            codex_signal(r#"{"method":"item/commandExecution/requestApproval","id":7}"#),
            Ok(Some("approval"))
        );
        assert_eq!(codex_signal(r#"{"method":"item/started"}"#), Ok(None));
        assert!(codex_signal("{").is_err());
    }
}
