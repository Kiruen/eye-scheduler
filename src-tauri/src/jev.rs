use reqwest::{blocking::Client, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env,
    sync::OnceLock,
    time::{Duration, Instant},
};
use tauri::State;

const MODEL: &str = "jev-latest";
const ENDPOINT: &str = "https://api.typesafe.ai/v1/systemone";
const THRESHOLD: f32 = 0.8;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Advice {
    KeepWatching,
    WaitForStableSignal,
    ContinueRest,
}

#[derive(Deserialize)]
struct Response {
    model: String,
    answers: Answers,
}

#[derive(Deserialize)]
struct Answers {
    scheduler_advice: Answer,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Answer {
    Choice {
        choice: Advice,
        confidence: f32,
        probabilities: BTreeMap<String, f32>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResultView {
    model: String,
    choice: Advice,
    confidence: f32,
    requires_review: bool,
    elapsed_ms: u128,
}

fn decision_input(snapshot: &Value) -> Result<Value, String> {
    let phase = snapshot["state"].as_str().ok_or("正在等待调度快照")?;
    let now = snapshot["sessionMs"].as_u64().ok_or("正在等待调度时钟")?;
    let event_counts = snapshot["windowEvents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| {
            item["sessionMs"]
                .as_u64()
                .is_some_and(|at| at <= now && now - at <= 2000)
        })
        .filter_map(|item| item["event"].as_str())
        .fold(BTreeMap::new(), |mut counts, event| {
            *counts.entry(event).or_insert(0u32) += 1;
            counts
        });
    Ok(json!({
        "mode": if snapshot["demo"] == true { "demo" } else { "live" },
        "phase": phase,
        "phase_duration_ms": snapshot["phaseMs"],
        "input_idle_ms": snapshot["idleMs"],
        "event_counts_over_last_2_seconds": event_counts
    }))
}

fn api_key() -> Option<String> {
    env::var("TYPESAFE_API_KEY")
        .ok()
        .map(|key| key.trim().to_owned())
        .filter(|key| !key.is_empty())
}

#[tauri::command]
pub(crate) fn jev_status() -> bool {
    api_key().is_some()
}

#[tauri::command]
pub(crate) async fn jev_advise(state: State<'_, crate::Shared>) -> Result<ResultView, String> {
    let key = api_key().ok_or("请设置 TYPESAFE_API_KEY 后重新启动 EyeScheduler")?;
    let input = decision_input(&state.latest.lock().unwrap())?;
    tauri::async_runtime::spawn_blocking(move || {
        static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
        let client = CLIENT.get_or_init(|| {
            Client::builder()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(5))
                .build()
        }).as_ref().map_err(|_| "无法初始化 TypeSafe HTTPS 客户端")?;
        let started = Instant::now();
        let response = client.post(ENDPOINT).bearer_auth(key).json(&json!({
            "model": MODEL,
            "state": input,
            "questions": {
                "scheduler_advice": {
                    "type": "choice",
                    "instructions": "Advise an operator about attention scheduling from the current phase and recent event counts. Treat absent or ambiguous evidence conservatively. Do not infer a task is waiting from input inactivity alone.",
                    "criteria": {
                        "keep_watching": "Use for ambiguous or active desktop states, or signals that may require attention.",
                        "wait_for_stable_signal": "Use for the candidate phase when it makes sense to wait for the explicit waiting signal and input to stabilize.",
                        "continue_rest": "Use only when already resting, input is quiet and there is no sign of a dialog or attention demand."
                    }
                }
            }
        })).send().map_err(|error| {
            if error.is_timeout() { "Jev 请求超时" } else { "无法连接 TypeSafe Jev" }
        })?;
        if !response.status().is_success() {
            return Err(format!("TypeSafe Jev 返回 HTTP {}", response.status().as_u16()));
        }
        let parsed: Response = response.json().map_err(|_| "Jev 返回的决策格式无效")?;
        let Answer::Choice { choice, confidence, probabilities } = parsed.answers.scheduler_advice;
        if !(0.0..=1.0).contains(&confidence)
            || probabilities.len() != 3
            || ["keep_watching", "wait_for_stable_signal", "continue_rest"]
                .iter().any(|option| !probabilities.get(*option).is_some_and(|value| (0.0..=1.0).contains(value)))
        {
            return Err("Jev 返回的置信度或选项概率无效".into());
        }
        Ok(ResultView {
            model: parsed.model,
            choice,
            confidence,
            requires_review: confidence < THRESHOLD,
            elapsed_ms: started.elapsed().as_millis(),
        })
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decision_input_only_includes_recent_event_codes_and_scheduler_metrics() {
        let input = decision_input(&json!({
            "state": "candidate", "sessionMs": 2500, "phaseMs": 800, "idleMs": 430, "demo": false,
            "reason": "excluded", "windowEvents": [
                {"sessionMs": 2400, "event": "LOW_KEYBOARD", "details": {"key": "excluded"}},
                {"sessionMs": 500, "event": "LOW_KEYBOARD", "title": "excluded"},
                {"sessionMs": 499, "event": "WGC_FRAME"}
            ]
        }))
        .unwrap();
        assert_eq!(
            input,
            json!({
                "mode": "live", "phase": "candidate", "phase_duration_ms": 800,
                "input_idle_ms": 430, "event_counts_over_last_2_seconds": {"LOW_KEYBOARD": 2}
            })
        );
    }
}
