use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::sidecar_log::SidecarLog;

#[cfg(windows)]
#[path = "windows_proxy.rs"]
mod windows_proxy;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RpcError {
    pub code: Value,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

impl RpcError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: Value::String(code.into()),
            message: message.into(),
            phase: None,
            stage: None,
            request_id: None,
        }
    }
}

type Reply = Result<Value, RpcError>;

#[derive(Clone, Serialize)]
pub struct Status {
    pub connected: bool,
    pub error: Option<RpcError>,
}

struct Relay {
    input: Option<ChildStdin>,
    pending: HashMap<String, oneshot::Sender<Reply>>,
    failure: Option<RpcError>,
}

struct Process {
    child: Child,
    #[cfg(windows)]
    _job: job::KillOnClose,
}

pub struct Bridge {
    relay: Arc<Mutex<Relay>>,
    process: Mutex<Option<Process>>,
    request_id: AtomicU64,
}

impl Bridge {
    pub fn start(app: AppHandle, data_dir: &Path, generation: u64, log: Arc<SidecarLog>) -> Self {
        let relay = Arc::new(Mutex::new(Relay {
            input: None,
            pending: HashMap::new(),
            failure: None,
        }));
        let process = match spawn(&app, data_dir) {
            Ok((process, input, output, stderr)) => {
                let diagnostics = Arc::clone(&log);
                thread::spawn(move || diagnostics.collect(stderr));
                relay.lock().unwrap().input = Some(input);
                let subscribed = Arc::clone(&relay);
                let diagnostics = Arc::clone(&log);
                thread::spawn(move || read_stdout(output, &subscribed, &app, &diagnostics, generation));
                Some(process)
            }
            Err(error) => {
                log.record(error.code.as_str().unwrap_or("SIDECAR_SPAWN"));
                relay.lock().unwrap().failure = Some(error);
                None
            }
        };
        Self {
            relay,
            process: Mutex::new(process),
            request_id: AtomicU64::new(0),
        }
    }

    pub fn status(&self) -> Status {
        let relay = self.relay.lock().unwrap();
        Status {
            connected: relay.input.is_some(),
            error: relay.failure.clone(),
        }
    }

    pub async fn request(&self, method: &str, params: Value) -> Reply {
        let id = self.request_id.fetch_add(1, Ordering::Relaxed).to_string();
        let (send, receive) = oneshot::channel();
        {
            let mut relay = self.relay.lock().unwrap();
            let input = relay.input.as_mut().ok_or_else(disconnected)?;
            write_frame(input, &id, method, params)?;
            relay.pending.insert(id.clone(), send);
        }
        let deadline = match method {
            "workspace.permission.repair" => 300,
            "settings.voice.enroll" => 120,
            _ => 45,
        };
        match tokio::time::timeout(Duration::from_secs(deadline), receive).await {
            Ok(result) => result.unwrap_or_else(|_| Err(disconnected())),
            Err(_) => {
                self.relay.lock().unwrap().pending.remove(&id);
                Err(RpcError::new(
                    "SIDECAR_TIMEOUT",
                    "Python Sidecar 请求超时。",
                ))
            }
        }
    }

    pub fn shutdown(&self) {
        if let Some(mut input) = self.relay.lock().unwrap().input.take() {
            let _ = write_frame(&mut input, "shutdown", "app.shutdown", json!({}));
        }
        let _ = self.wait_for_shutdown(Duration::from_secs(3));
    }

    pub fn finish_update_shutdown(&self) -> Reply {
        let sent = self.relay.lock().unwrap().input.take().ok_or_else(disconnected)
            .and_then(|mut input| write_frame(&mut input, "shutdown", "app.shutdown", json!({})));
        let result = self.wait_for_shutdown(Duration::from_secs(15));
        sent.and(result)
    }

    fn wait_for_shutdown(&self, timeout: Duration) -> Reply {
        let Some(mut process) = self.process.lock().unwrap().take() else {
            return Ok(Value::Null);
        };
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            match process.child.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(Value::Null),
                Ok(Some(status)) => return Err(RpcError::new("SIDECAR_SHUTDOWN", status.to_string())),
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(error) => return Err(RpcError::new("SIDECAR_SHUTDOWN", error.to_string())),
            }
        }
        process.child.kill().and_then(|()| process.child.wait())
            .map_err(|error| RpcError::new("SIDECAR_SHUTDOWN", error.to_string()))?;
        Err(RpcError::new("SIDECAR_SHUTDOWN_TIMEOUT", "白厄未能正常退出，安装未启动。"))
    }
}

fn disconnected() -> RpcError {
    RpcError::new("SIDECAR_DISCONNECTED", "Python Sidecar 连接已关闭。")
}

fn write_frame(
    input: &mut ChildStdin,
    id: &str,
    method: &str,
    params: Value,
) -> Result<(), RpcError> {
    serde_json::to_writer(
        &mut *input,
        &json!({"id": id, "method": method, "params": params}),
    )
    .map_err(|_| disconnected())?;
    input
        .write_all(b"\n")
        .and_then(|()| input.flush())
        .map_err(|_| disconnected())
}

fn read_stdout(output: ChildStdout, relay: &Mutex<Relay>, app: &AppHandle, log: &SidecarLog, generation: u64) {
    let mut failure = disconnected();
    for line in BufReader::new(output).lines() {
        let frame = line
            .ok()
            .and_then(|line| serde_json::from_str::<Value>(&line).ok());
        let Some(frame) = frame else {
            failure = RpcError::new(
                "SIDECAR_PROTOCOL",
                "Python Sidecar 返回了无效的 JSONL 消息。",
            );
            break;
        };
        if frame["kind"] == "event" {
            let _ = app.emit("sidecar-event", frame);
        } else if let Some(id) = frame["id"].as_str() {
            let reply = if let Some(error) = frame.get("error") {
                Err(serde_json::from_value(error.clone()).unwrap_or_else(|_| {
                    RpcError::new("SIDECAR_PROTOCOL", "Python Sidecar 返回了无效的错误消息。")
                }))
            } else {
                frame.get("result").cloned().ok_or_else(|| {
                    RpcError::new("SIDECAR_PROTOCOL", "Python Sidecar 响应缺少结果。")
                })
            };
            if let Some(pending) = relay.lock().unwrap().pending.remove(id) {
                let _ = pending.send(reply);
            }
        } else {
            failure = RpcError::new("SIDECAR_PROTOCOL", "Python Sidecar 响应缺少请求编号。");
            break;
        }
    }
    let status = Status {
        connected: false,
        error: Some(failure.clone()),
    };
    let unexpected = {
        let mut relay = relay.lock().unwrap();
        let running = relay.input.take().is_some();
        relay.failure = Some(failure.clone());
        for (_, pending) in relay.pending.drain() {
            let _ = pending.send(Err(failure.clone()));
        }
        running
    };
    if unexpected {
        log.record(failure.code.as_str().unwrap_or("SIDECAR_DISCONNECTED"));
        let _ = app.emit("sidecar-status", status);
        crate::recovery::sidecar_ended(app.clone(), generation);
    }
}

fn root() -> PathBuf {
    std::env::var_os("PHAINON_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(".."))
}

fn python(root: &Path) -> PathBuf {
    if let Some(value) = std::env::var_os("PHAINON_PYTHON") {
        return PathBuf::from(value);
    }
    let venv = root.join(if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    });
    if venv.is_file() {
        venv
    } else {
        PathBuf::from(if cfg!(windows) { "python" } else { "python3" })
    }
}

fn launch_command(app: &AppHandle) -> Result<Command, RpcError> {
    let resources = app.path().resource_dir()
        .map_err(|error| RpcError::new("SIDECAR_RESOURCES", error.to_string()))?;
    let bundled = resources.join("sidecar/phainon-agent-sidecar.exe");
    if bundled.try_exists().map_err(|error| RpcError::new("SIDECAR_RESOURCES", error.to_string()))? {
        let mut command = Command::new(bundled);
        command.current_dir(&resources)
            .env("PHAINON_MOBILE_DIST", resources.join("mobile"))
            .env("PHAINON_BUNDLED_ASSETS", resources.join("assets"))
            .env_remove("PYTHONPATH")
            .env_remove("PYTHONHOME");
        return Ok(command);
    }
    if !(tauri::is_dev() || std::env::var_os("PHAINON_PYTHON").is_some()
        || std::env::var_os("PHAINON_ROOT").is_some()) {
        return Err(RpcError::new("SIDECAR_MISSING", "安装目录缺少内置 Sidecar。请重新安装 Phainon。"));
    }
    let root = root()
        .canonicalize()
        .map_err(|error| RpcError::new("SIDECAR_ROOT", error.to_string()))?;
    let mut paths = vec![root.join("src")];
    if let Some(inherited) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&inherited));
    }
    let python_path = std::env::join_paths(paths)
        .map_err(|error| RpcError::new("SIDECAR_ROOT", error.to_string()))?;
    let mut command = Command::new(python(&root));
    command.args(["-u", "-m", "phainon_agent.backend.sidecar"])
        .current_dir(&root)
        .env("PYTHONPATH", python_path)
        .env("PYTHONUTF8", "1");
    Ok(command)
}

fn spawn(app: &AppHandle, data_dir: &Path) -> Result<(Process, ChildStdin, ChildStdout, ChildStderr), RpcError> {
    let mut command = launch_command(app)?;
    command.env("PHAINON_APP_DATA", data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        windows_proxy::apply(&mut command);
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|error| RpcError::new("SIDECAR_SPAWN", error.to_string()))?;
    #[cfg(windows)]
    let job = job::KillOnClose::assign(&child).map_err(|error| {
        let _ = child.kill();
        let _ = child.wait();
        RpcError::new("SIDECAR_JOB", error.to_string())
    })?;
    let input = child.stdin.take().expect("Sidecar stdin was piped");
    let output = child.stdout.take().expect("Sidecar stdout was piped");
    let stderr = child.stderr.take().expect("Sidecar stderr was piped");
    Ok((
        Process {
            child,
            #[cfg(windows)]
            _job: job,
        },
        input,
        output,
        stderr,
    ))
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    // 作业句柄由进程持有，关闭主窗时会一并结束未退出的子进程。
    pub struct KillOnClose(HANDLE);
    unsafe impl Send for KillOnClose {}

    impl KillOnClose {
        pub fn assign(child: &Child) -> std::io::Result<Self> {
            // 指针指向本地结构体；返回的作业句柄由 Self 独占。
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return Err(std::io::Error::last_os_error());
                }
                let job = Self(handle);
                let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of_val(&limits) as u32,
                ) == 0
                    || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
                {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(job)
            }
        }
    }

    impl Drop for KillOnClose {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}
