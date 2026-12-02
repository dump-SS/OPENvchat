// dreamchat Tauri 壳。
// dev：beforeDevCommand 已起 tsx 服务，窗口直接连 devUrl。
// release：从 server-bundle/ 拉起 node 侧车（server.mjs），等端口就绪再开窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

static SERVER_CHILD: Mutex<Option<Child>> = Mutex::new(None);

// DWM 亮暗标记：让 acrylic 的降级色跟随应用主题而非系统主题（对齐微信行为）。
// 前端 emit "dc-theme" 事件（core:default 已授权），此处监听并设置——远程页面零 ACL 额外成本。
#[cfg(windows)]
mod dwm {
    #[link(name = "dwmapi")]
    extern "system" {
        pub fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const core::ffi::c_void, size: u32) -> i32;
    }
}

fn main() {
    #[cfg(not(debug_assertions))]
    start_server_sidecar();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            #[cfg(windows)]
            {
                use tauri::{Listener, Manager};
                let handle = app.handle().clone();
                app.listen_any("dc-theme", move |event| {
                    let dark = event.payload().contains("true");
                    if let Some(w) = handle.get_webview_window("main") {
                        if let Ok(h) = w.hwnd() {
                            let v: i32 = if dark { 1 } else { 0 };
                            unsafe {
                                dwm::DwmSetWindowAttribute(h.0 as isize, 20, &v as *const i32 as *const core::ffi::c_void, 4);
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build tauri application");

    app.run(|_handle, event| {
        if let tauri::RunEvent::Exit = event {
            #[cfg(not(debug_assertions))]
            if let Some(mut child) = SERVER_CHILD.lock().unwrap().take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
}

// ———— release：node 侧车 ————

// Windows Job Object：无论壳以何种方式退出（正常/崩溃/强杀），内核自动终结侧车
#[cfg(all(windows, not(debug_assertions)))]
mod job {
    #![allow(non_snake_case)]
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION,
        IoInfo: IO_COUNTERS,
        ProcessMemoryLimit: usize,
        JobMemoryLimit: usize,
        PeakProcessMemoryUsed: usize,
        PeakJobMemoryUsed: usize,
    }
    #[repr(C)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        PerProcessUserTimeLimit: i64,
        PerJobUserTimeLimit: i64,
        LimitFlags: u32,
        MinimumWorkingSetSize: usize,
        MaximumWorkingSetSize: usize,
        ActiveProcessLimit: u32,
        Affinity: usize,
        PriorityClass: u32,
        SchedulingClass: u32,
    }
    #[repr(C)]
    #[allow(dead_code)]
    struct IO_COUNTERS {
        ReadOperationCount: u64,
        WriteOperationCount: u64,
        OtherOperationCount: u64,
        ReadTransferCount: u64,
        WriteTransferCount: u64,
        OtherTransferCount: u64,
    }

    extern "system" {
        fn CreateJobObjectA(lpJobAttributes: *mut core::ffi::c_void, lpName: *const u8) -> *mut core::ffi::c_void;
        fn SetInformationJobObject(
            hJob: *mut core::ffi::c_void,
            lpJobObjectInformationLevel: i32,
            lpJobObjectInformation: *mut core::ffi::c_void,
            cbJobObjectInformationLength: u32,
        ) -> i32;
        fn AssignProcessToJobObject(hJob: *mut core::ffi::c_void, hProcess: *mut core::ffi::c_void) -> i32;
    }

    const JobObjectExtendedLimitInformation: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;

    /// 把子进程装入"壳死即全灭"的 Job。返回值仅用于日志。
    pub fn kill_with_parent(child: &Child) -> bool {
        unsafe {
            let job = CreateJobObjectA(core::ptr::null_mut(), core::ptr::null());
            if job.is_null() {
                return false;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = core::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &mut info as *mut _ as *mut core::ffi::c_void,
                core::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0 {
                return false;
            }
            AssignProcessToJobObject(job, child.as_raw_handle() as *mut core::ffi::c_void) != 0
        }
    }
}

#[cfg(not(debug_assertions))]
fn server_bundle_candidates() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(p) = std::env::var("DREAMCHAT_SERVER_BUNDLE") {
        dirs.push(PathBuf::from(p));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() {
            // NSIS 安装后：资源在 exe 旁
            dirs.push(d.join("server-bundle"));
            // target/release 直接运行：app/src-tauri/server-bundle
            dirs.push(d.join("..").join("..").join("src-tauri").join("server-bundle"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        dirs.push(cwd.join("src-tauri").join("server-bundle"));
        dirs.push(cwd.join("server-bundle"));
    }
    dirs
}

// 数据根解析（安装场景）：env > exe 旁 data-root.txt > %APPDATA%/dreamchat/data-root.txt
// 都没有时首次运行：默认 %APPDATA%/dreamchat/data 并写标记，设置页会显示当前数据根
#[cfg(not(debug_assertions))]
fn resolve_data_root() -> Option<String> {
    use std::io::Write;

    if let Ok(p) = std::env::var("DREAMCHAT_DATA_ROOT") {
        if !p.trim().is_empty() {
            return Some(p);
        }
    }
    let read_marker = |p: &PathBuf| -> Option<String> {
        std::fs::read_to_string(p)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() {
            if let Some(v) = read_marker(&d.join("data-root.txt")) {
                return Some(v);
            }
        }
    }
    let appdata = std::env::var("APPDATA").ok()?;
    let marker_dir = PathBuf::from(&appdata).join("dreamchat");
    let marker = marker_dir.join("data-root.txt");
    if let Some(v) = read_marker(&marker) {
        return Some(v);
    }
    let default_data = marker_dir.join("data");
    let _ = std::fs::create_dir_all(&default_data);
    let _ = std::fs::create_dir_all(&marker_dir);
    if let Ok(mut f) = std::fs::File::create(&marker) {
        let _ = writeln!(f, "{}", default_data.display());
    }
    eprintln!(
        "[dreamchat] 首次运行：数据目录默认 {}（在设置页查看；换目录请编辑 {} 或设 DREAMCHAT_DATA_ROOT）",
        default_data.display(),
        marker.display()
    );
    Some(default_data.display().to_string())
}

#[cfg(not(debug_assertions))]
fn start_server_sidecar() {
    let bundle = server_bundle_candidates()
        .into_iter()
        .find(|d| d.join("server.mjs").exists());
    let bundle = match bundle {
        Some(b) => b,
        None => {
            eprintln!("[dreamchat] 未找到 server-bundle/，窗口将尝试直连已运行的服务");
            return;
        }
    };

    let node = bundle.join("node.exe");
    let script = bundle.join("server.mjs");
    let data_root = resolve_data_root();

    let mut cmd = Command::new(&node);
    cmd.arg(&script)
        .env("PORT", "8787")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(root) = &data_root {
        cmd.env("DREAMCHAT_DATA_ROOT", root);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    match cmd.spawn() {
        Ok(child) => {
            #[cfg(all(windows, not(debug_assertions)))]
            {
                if job::kill_with_parent(&child) {
                    // Job Object 已保证壳死即侧车死；Exit 钩子里的 kill 只是礼貌性提前
                } else {
                    eprintln!("[dreamchat] Job Object 装载失败，依赖 Exit 钩子清理");
                }
            }
            let _ = &child;
            *SERVER_CHILD.lock().unwrap() = Some(child);
            wait_for_port("127.0.0.1", 8787, Duration::from_secs(60));
        }
        Err(e) => {
            eprintln!("[dreamchat] 侧车启动失败: {e}");
        }
    }
}

#[cfg(not(debug_assertions))]
fn wait_for_port(host: &str, port: u16, timeout: Duration) {
    let start = Instant::now();
    let addr = format!("{host}:{port}");
    while start.elapsed() < timeout {
        if TcpStream::connect(&addr).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    eprintln!("[dreamchat] 等待 {addr} 超时，继续启动窗口");
}
