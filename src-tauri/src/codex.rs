use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

fn executable() -> Option<PathBuf> {
    let name = "codex.exe";
    if let Some(path) = std::env::var_os("EYESCHEDULER_CODEX_EXE").map(PathBuf::from) {
        return (path.is_absolute() && path.is_file()).then_some(path);
    }
    let program = std::env::var_os("PATH").and_then(|path| {
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|candidate| candidate.is_file())
    });
    program.or_else(|| {
        let root = PathBuf::from(std::env::var_os("APPDATA")?)
            .join("npm/node_modules/@openai/codex/node_modules/@openai");
        for architecture in ["x64", "arm64"] {
            let vendor = root.join(format!("codex-win32-{architecture}/vendor"));
            let Ok(platforms) = std::fs::read_dir(vendor) else {
                continue;
            };
            for platform in platforms.flatten() {
                for folder in ["codex", "bin"] {
                    let path = platform.path().join(folder).join(name);
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
        }
        None
    })
}

pub fn handshake() -> Result<Value, String> {
    let path =
        executable().ok_or("未找到 codex.exe。可用 EYESCHEDULER_CODEX_EXE 指定绝对路径。")?;
    let cwd = std::env::temp_dir();
    let mut child = Command::new(path)
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(cwd)
        .creation_flags(0x08000000)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;

    let result = (|| {
        let mut input = child.stdin.take().ok_or("无法连接 App Server stdin")?;
        let output = child.stdout.take().ok_or("无法连接 App Server stdout")?;
        writeln!(
            input,
            "{}",
            json!({"id": 1, "method": "initialize",
            "params": {"clientInfo": {"name": "eyescheduler", "version": "0.1.0"}}})
        )
        .map_err(|error| error.to_string())?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if message["id"] == 1 {
                    let _ = tx.send(message);
                    break;
                }
            }
        });
        let start = Instant::now();
        let message = rx
            .recv_timeout(Duration::from_secs(8))
            .map_err(|error| format!("App Server 握手未完成（{error}）"))?;
        if let Some(error) = message.get("error") {
            return Err(format!("initialize 返回错误（{error}）"));
        }
        let data = message.get("result").ok_or("initialize 缺少 result")?;
        writeln!(input, "{}", json!({"method": "initialized"}))
            .map_err(|error| error.to_string())?;
        Ok(json!({"transport": "stdio", "initialized": true,
            "userAgent": data.get("userAgent"),
            "platformFamily": data.get("platformFamily"),
            "platformOs": data.get("platformOs"),
            "responseMs": start.elapsed().as_secs_f64() * 1000.0}))
    })();

    let _ = child.kill();
    let _ = child.wait();
    result
}
