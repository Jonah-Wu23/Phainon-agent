use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const LIMIT: usize = 64 * 1024;
const MAX_LINES: usize = 64;
const MAX_INPUT: usize = 1024;

pub(crate) struct SidecarLog {
    pub(crate) directory: PathBuf,
    lines: Mutex<VecDeque<String>>,
}

impl SidecarLog {
    pub(crate) fn new(data_dir: &Path) -> Self {
        Self {
            directory: data_dir.join("logs"),
            lines: Mutex::new(VecDeque::new()),
        }
    }

    pub(crate) fn record(&self, detail: impl Into<String>) {
        let mut lines = self.lines.lock().unwrap();
        push(&mut lines, detail.into());
        if let Err(error) = self.append(lines.back().unwrap()) {
            let detail = format!("SIDECAR_LOG_IO: {} ({:?})", error.kind(), error.raw_os_error());
            eprintln!("{detail}");
            push(&mut lines, detail);
        }
    }

    pub(crate) fn snapshot(&self) -> String {
        self.lines.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n")
    }

    fn append(&self, detail: &str) -> io::Result<()> {
        fs::create_dir_all(&self.directory)?;
        let path = self.directory.join("sidecar.log");
        let mut file = OpenOptions::new().create(true).write(true).truncate(false).open(path)?;
        if file.metadata()?.len() + detail.len() as u64 + 1 > LIMIT as u64 {
            file.set_len(0)?;
        }
        file.seek(SeekFrom::End(0))?;
        writeln!(file, "{detail}")
    }

    pub(crate) fn collect(&self, stderr: impl Read) {
        let mut reader = BufReader::new(stderr);
        loop {
            let mut line = Vec::new();
            match (&mut reader).take(MAX_INPUT as u64).read_until(b'\n', &mut line) {
                Ok(0) => return,
                Ok(_) if line.last() != Some(&b'\n') && line.len() == MAX_INPUT => {
                    self.record("SIDECAR_STDERR: 超长诊断详情已隐藏");
                    if let Err(error) = reader.skip_until(b'\n') {
                        self.record(format!("SIDECAR_STDERR_IO: {}", error.kind()));
                        return;
                    }
                }
                Ok(_) => {
                    if let Some(detail) = public_detail(String::from_utf8_lossy(&line).trim()) {
                        self.record(detail);
                    }
                }
                Err(error) => {
                    self.record(format!("SIDECAR_STDERR_IO: {}", error.kind()));
                    return;
                }
            }
        }
    }
}

fn push(lines: &mut VecDeque<String>, detail: String) {
    if lines.len() == MAX_LINES {
        lines.pop_front();
    }
    lines.push_back(detail);
}

// 只保留已知的固定错误类型和原因。异常详情可能携带密钥、配置或个人路径。
fn public_detail(line: &str) -> Option<&'static str> {
    match line {
        "sqlite3.DatabaseError: file is not a database" => return Some("sqlite3.DatabaseError: file is not a database"),
        "sqlite3.DatabaseError: database disk image is malformed" => return Some("sqlite3.DatabaseError: database disk image is malformed"),
        "sqlite3.OperationalError: database is locked" => return Some("sqlite3.OperationalError: database is locked"),
        "sqlite3.OperationalError: unable to open database file" => return Some("sqlite3.OperationalError: unable to open database file"),
        "Traceback (most recent call last):" => return Some("Python Traceback（详细上下文已隐藏）"),
        "该数据目录已有运行中的 Phainon Sidecar。" => return Some("该数据目录已有运行中的 Phainon Sidecar。"),
        "" => return None,
        _ => {}
    }
    let kind = line.split_once(':').map(|(kind, _)| kind);
    let detail = match kind {
        Some("sqlite3.DatabaseError") => "sqlite3.DatabaseError（详情已隐藏）",
        Some("sqlite3.OperationalError") => "sqlite3.OperationalError（详情已隐藏）",
        Some("json.decoder.JSONDecodeError") => "json.decoder.JSONDecodeError（配置 JSON 无法读取）",
        Some("PermissionError") => "PermissionError（详情已隐藏）",
        Some("FileNotFoundError") => "FileNotFoundError（详情已隐藏）",
        Some("ModuleNotFoundError") => "ModuleNotFoundError（详情已隐藏）",
        Some("ImportError") => "ImportError（详情已隐藏）",
        Some("KeyError") => "KeyError（详情已隐藏）",
        Some("ValueError") => "ValueError（详情已隐藏）",
        _ if line.starts_with("[PYI-") => "PyInstaller 引导程序报错（详情已隐藏）",
        _ if line.starts_with("File ") || line.starts_with('^') => return None,
        _ => "SIDECAR_STDERR: 诊断详情已隐藏",
    };
    Some(detail)
}
