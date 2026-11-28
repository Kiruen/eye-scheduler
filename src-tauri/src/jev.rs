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
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    confidence: f32,
    lookback_ms: u64,
    timeout_ms: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            confidence: 0.8,
            lookback_ms: 2000,
            timeout_ms: 5000,
        }
    }
}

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
    probabilities: BTreeMap<String, f32>,
    request: Value,
}

fn decision_input(snapshot: &Value, lookback_ms: u64) -> Result<Value, String> {
    let phase = snapshot["state"].as_str().ok_or("正在等待调度快照")?;
    let now = snapshot["sessionMs"].as_u64().ok_or("正在等待调度时钟")?;
    let event_counts = snapshot["windowEvents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| {
            item["sessionMs"]
                .as_u64()
                .is_some_and(|at| at <= now && now - at <= lookback_ms)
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
        "event_window_ms": lookback_ms,
        "event_counts": event_counts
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

fn request_body(input: Value) -> Value {
    json!({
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
    })
}

fn prepare(
    state: &crate::Shared,
    source: Option<String>,
    settings: Option<Settings>,
) -> Result<(Value, Settings), String> {
    let settings = settings.unwrap_or_default();
    if !(0.5..=1.0).contains(&settings.confidence)
        || !(500..=10_000).contains(&settings.lookback_ms)
        || !(1000..=15_000).contains(&settings.timeout_ms)
    {
        return Err("Jev 设置超出允许范围".into());
    }
    let input = match source.as_deref().unwrap_or("live") {
        "live" => decision_input(&state.latest.lock().unwrap(), settings.lookback_ms)?,
        "waiting" => {
            json!({"mode":"demo","phase":"candidate","phase_duration_ms":1800,"input_idle_ms":1750,"event_window_ms":settings.lookback_ms,"event_counts":{}})
        }
        "dialog" => {
            json!({"mode":"demo","phase":"watching","phase_duration_ms":200,"input_idle_ms":140,"event_window_ms":settings.lookback_ms,"event_counts":{"DIALOGSTART":1}})
        }
        _ => return Err("未知的 Jev 输入样例".into()),
    };
    Ok((request_body(input), settings))
}

#[tauri::command]
pub(crate) fn jev_preview(
    state: State<'_, crate::Shared>,
    source: Option<String>,
    settings: Option<Settings>,
) -> Result<Value, String> {
    prepare(&state, source, settings).map(|(request, _)| request)
}

#[tauri::command]
pub(crate) async fn jev_advise(
    state: State<'_, crate::Shared>,
    source: Option<String>,
    settings: Option<Settings>,
) -> Result<ResultView, String> {
    let key = api_key().ok_or("请设置 TYPESAFE_API_KEY 后重新启动 EyeScheduler")?;
    let (body, settings) = prepare(&state, source, settings)?;
    tauri::async_runtime::spawn_blocking(move || {
        static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
        let client = CLIENT
            .get_or_init(|| {
                Client::builder()
                    .redirect(Policy::none())
                    .connect_timeout(Duration::from_secs(2))
                    .build()
            })
            .as_ref()
            .map_err(|_| "无法初始化 TypeSafe HTTPS 客户端")?;
        let started = Instant::now();
        let response = client
            .post(ENDPOINT)
            .bearer_auth(key)
            .timeout(Duration::from_millis(settings.timeout_ms))
            .json(&body)
            .send()
            .map_err(|error| {
                if error.is_timeout() {
                    "Jev 请求超时"
                } else {
                    "无法连接 TypeSafe Jev"
                }
            })?;
        if !response.status().is_success() {
            return Err(format!(
                "TypeSafe Jev 返回 HTTP {}",
                response.status().as_u16()
            ));
        }
        let parsed: Response = response.json().map_err(|_| "Jev 返回的决策格式无效")?;
        let Answer::Choice {
            choice,
            confidence,
            probabilities,
        } = parsed.answers.scheduler_advice;
        if !(0.0..=1.0).contains(&confidence)
            || probabilities.len() != 3
            || ["keep_watching", "wait_for_stable_signal", "continue_rest"]
                .iter()
                .any(|option| {
                    !probabilities
                        .get(*option)
                        .is_some_and(|value| (0.0..=1.0).contains(value))
                })
        {
            return Err("Jev 返回的置信度或选项概率无效".into());
        }
        Ok(ResultView {
            model: parsed.model,
            choice,
            confidence,
            requires_review: confidence < settings.confidence,
            elapsed_ms: started.elapsed().as_millis(),
            probabilities,
            request: body,
        })
    })
    .await
    .map_err(|error| error.to_string())?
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
        }), 2000)
        .unwrap();
        assert_eq!(
            input,
            json!({
                "mode": "live", "phase": "candidate", "phase_duration_ms": 800,
                "input_idle_ms": 430, "event_window_ms": 2000, "event_counts": {"LOW_KEYBOARD": 2}
            })
        );
    }
}
