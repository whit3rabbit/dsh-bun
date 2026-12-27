// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod page_dialogs;

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewWindowBuilder, WindowEvent};

fn target_triple() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64", target_env = "gnu"))]
    return "x86_64-pc-windows-gnu";
    #[cfg(all(target_os = "windows", target_arch = "x86_64", not(target_env = "gnu")))]
    return "x86_64-pc-windows-msvc";
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return "aarch64-pc-windows-msvc";
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return "aarch64-apple-darwin";
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return "x86_64-apple-darwin";
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    return "x86_64-unknown-linux-gnu";
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    return "aarch64-unknown-linux-gnu";
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64")
    )))]
    return "unknown";
}

fn find_sidecar_path() -> Result<PathBuf, String> {
    let triple = target_triple();
    let ext = std::env::consts::EXE_SUFFIX;

    // 1. Check relative to current executable (production bundle)
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            let candidates = [
                parent.join(format!("dsh-bun{}", ext)),
                parent.join(format!("dsh-bun-{}{}", triple, ext)),
                parent.join(format!("dsh-bun-x86_64-pc-windows-gnu{}", ext)),
                parent.join(format!("dsh-bun-x86_64-pc-windows-msvc{}", ext)),
                parent.join("binaries").join(format!("dsh-bun{}", ext)),
                parent.join("binaries").join(format!("dsh-bun-{}{}", triple, ext)),
                parent.join("binaries").join(format!("dsh-bun-x86_64-pc-windows-gnu{}", ext)),
                parent.join("binaries").join(format!("dsh-bun-x86_64-pc-windows-msvc{}", ext)),
            ];
            for c in candidates {
                if c.exists() {
                    return Ok(c);
                }
            }
        }
    }

    // 2. Check CARGO_MANIFEST_DIR (development mode)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let dev_candidates = [
        manifest_dir.join("binaries").join(format!("dsh-bun{}", ext)),
        manifest_dir.join("..").join("..").join("dist").join(format!("dsh-bun{}", ext)),
        manifest_dir.join("binaries").join(format!("dsh-bun-{}{}", triple, ext)),
        manifest_dir.join("binaries").join(format!("dsh-bun-x86_64-pc-windows-gnu{}", ext)),
        manifest_dir.join("binaries").join(format!("dsh-bun-x86_64-pc-windows-msvc{}", ext)),
    ];
    for c in dev_candidates {
        if c.exists() {
            return Ok(c);
        }
    }

    Err(format!(
        "Could not find dsh-bun sidecar binary for triple '{}'. Ensure scripts/build-sidecar.ts was run.",
        triple
    ))
}

/// A launch file: what to run instead of the bundled engine, for a product that brings its own engine and settings.
#[derive(Debug, PartialEq, serde::Deserialize)]
struct Launch {
    /// The program and its first arguments. It must accept the sidecar's arguments and print the same address line.
    command: Vec<String>,
    /// Variables to add, because an app that is not started from a terminal gets few.
    #[serde(default)]
    env: HashMap<String, String>,
    /// The window's title.
    title: Option<String>,
}

fn read_launch_file(file: &Path) -> Result<Launch, String> {
    let text = std::fs::read_to_string(file).map_err(|err| format!("Could not read {}: {}", file.display(), err))?;
    let launch: Launch = serde_json::from_str(&text).map_err(|err| format!("{} is not a launch file: {}", file.display(), err))?;
    if launch.command.is_empty() {
        return Err(format!("{} names no command", file.display()));
    }
    Ok(launch)
}

/// The launch file and the arguments to add to its command, from `--launch <file> [arguments...]`. Only a macOS app may
/// have one inside instead, because Finder passes no arguments. Elsewhere, a file beside the program is not trusted.
fn launch_file(mut args: impl Iterator<Item = OsString>, inside: Option<PathBuf>) -> Option<(PathBuf, Vec<OsString>)> {
    match args.next() {
        Some(flag) if flag == "--launch" => Some((PathBuf::from(args.next().unwrap_or_default()), args.collect())),
        _ => inside.filter(|file| file.is_file()).map(|file| (file, Vec::new())),
    }
}

fn launch_file_inside_app() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let contents = std::env::current_exe().ok()?.parent()?.parent()?.to_path_buf();
    Some(contents.join("Resources").join("launch.json"))
}

fn launch_command(launch: &Launch, args: &[OsString], home: Option<PathBuf>) -> Command {
    let mut cmd = Command::new(&launch.command[0]);
    cmd.args(&launch.command[1..]).args(args).envs(&launch.env);
    // The command may give the current directory a meaning, so keep it. Finder starts apps in the root of the disk, though.
    let at_root = std::env::current_dir().map_or(true, |dir| dir.parent().is_none());
    if let (true, Some(home)) = (at_root, home) {
        cmd.current_dir(home);
    }
    cmd
}

/// The engine that is bundled with this app.
fn bundled_command(app_handle: &tauri::AppHandle) -> Result<Command, String> {
    let sidecar_path = find_sidecar_path()?;
    let mut cmd = Command::new(&sidecar_path);
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.join("..").join("..");
    if repo_root.exists() {
        cmd.current_dir(&repo_root);
    } else if let Some(parent) = sidecar_path.parent() {
        cmd.current_dir(parent);
    }
    // Linux packages install the sidecar in /usr/bin and its files in /usr/lib, where it cannot find them by
    // itself: it reads ripgrep from DSH_RG_PATH and native modules through NODE_PATH.
    if cfg!(target_os = "linux") {
        if let Ok(files) = app_handle.path().resource_dir().map(|dir| dir.join("binaries")) {
            if files.is_dir() {
                cmd.env("NODE_PATH", files.join("node_modules"));
                cmd.env("DSH_RG_PATH", files.join("rg"));
                cmd.current_dir(&files);
            }
        }
    }
    cmd.arg("web");
    Ok(cmd)
}

/// The port to ask the engine for. The page's storage belongs to its address with the port, so a new port at every start
/// would lose the layout and unsaved drafts. Each product gets its own, below the range that systems give out by themselves.
/// 0, which is any free port, when it is taken: by a second window, for example.
fn page_port(title: &str) -> u16 {
    // FNV-1a, because the standard library's hash may change between releases.
    let hash = title.bytes().fold(0x811c_9dc5_u32, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193));
    let port = 20_000 + (hash % 10_000) as u16;
    std::net::TcpListener::bind(("127.0.0.1", port)).map_or(0, |_| port)
}

/// Whether a link may leave the app. Other schemes can start local programs or open local files.
fn opens_outside(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

fn main() {
    // A launch file that cannot be used must not start the bundled engine instead, which has other settings.
    let launch = launch_file(std::env::args_os().skip(1), launch_file_inside_app())
        .map(|(file, args)| read_launch_file(&file).map(|launch| (launch, args)));
    let sidecar_child: Arc<Mutex<Option<std::process::Child>>> = Arc::new(Mutex::new(None));
    let sidecar_child_exit = sidecar_child.clone();
    let sidecar_child_window = sidecar_child.clone();

    tauri::Builder::default()
        .on_page_load(|_webview, _payload| {
            // WebKit treats the redirect after the token exchange as cross-site, because the splash
            // page started it, and omits the SameSite=Strict login cookie: the sign-in page opens.
            // One reload started by the engine's own page sends the cookie.
            #[cfg(target_os = "macos")]
            {
                static RELOADED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
                if _payload.event() == tauri::webview::PageLoadEvent::Finished
                    && _payload.url().scheme() == "http"
                    && !RELOADED.swap(true, std::sync::atomic::Ordering::Relaxed)
                {
                    let _ = _webview.eval("window.location.replace('/')");
                }
            }
        })
        .setup(move |app| {
            let app_handle = app.handle().clone();

            // The config sets `create: false`, because only a window built here can handle new-window requests. Without a
            // handler, links do nothing on macOS. Do not register tauri-plugin-shell: its page script cancels clicks on
            // `target="_blank"` links and then calls a command that the page has no permission for.
            let mut window = app.config().app.windows[0].clone();
            if let Some(Ok((Launch { title: Some(title), .. }, _))) = &launch {
                window.title = title.clone();
            }
            let title = window.title.clone();
            let webview = WebviewWindowBuilder::from_config(&app_handle, &window)?
                // The page receives dropped files. One that it does not want would open in place of the page.
                .on_navigation(|url| url.scheme() != "file")
                .on_new_window(move |url, _features| {
                    if opens_outside(&url) {
                        // The replacement, tauri-plugin-opener, would be another dependency for this one call.
                        #[allow(deprecated)]
                        if let Err(err) = tauri_plugin_shell::open::open(None, url.as_str(), None) {
                            eprintln!("[Tauri Desktop] Could not open a link in the default browser: {}", err);
                        }
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            #[cfg(target_os = "macos")]
            webview.with_webview(|webview| page_dialogs::install(&webview))?;
            #[cfg(not(target_os = "macos"))]
            let _ = webview;

            let sidecar_child_setup = sidecar_child.clone();

            let show_error = |handle: &tauri::AppHandle, msg: String| {
                let handle_inner = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Some(window) = handle_inner.get_webview_window("main") {
                        let safe_msg = msg.replace('\\', "\\\\").replace('\'', "\\'").replace('\n', " ");
                        let eval_js = format!(
                            "const el = document.getElementById('status-text'); if (el) {{ el.style.color = '#ef4444'; el.innerText = 'Startup failed: {}'; }}",
                            safe_msg
                        );
                        let _ = window.eval(&eval_js);
                    }
                });
            };

            // Spawn sidecar in a background thread
            thread::spawn(move || {
                let command = match launch {
                    Some(Ok((launch, args))) => Ok(launch_command(&launch, &args, app_handle.path().home_dir().ok())),
                    Some(Err(err)) => Err(err),
                    None => bundled_command(&app_handle),
                };
                let mut cmd = match command {
                    Ok(cmd) => cmd,
                    Err(err) => {
                        eprintln!("[Tauri Desktop Error] {}", err);
                        show_error(&app_handle, err);
                        return;
                    }
                };
                let program = PathBuf::from(cmd.get_program());
                println!("[Tauri Desktop] Spawning sidecar: {:?}", program);

                cmd.env("DSH_DESKTOP", "1");
                cmd.env("MIMALLOC_PURGE_DELAY", "0");
                cmd.args(["--no-open", "--port", &page_port(&title).to_string()]);
                // The engine stops when this pipe closes, which also happens when the shell crashes or is killed.
                cmd.env("DSH_EXIT_WITH_STDIN", "1");
                cmd.stdin(std::process::Stdio::piped());
                cmd.stdout(std::process::Stdio::piped());
                cmd.stderr(std::process::Stdio::inherit());

                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    const CREATE_NO_WINDOW: u32 = 0x08000000;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }

                match cmd.spawn() {
                    Ok(mut child) => {
                        let stdout = child.stdout.take();
                        *sidecar_child_setup.lock().unwrap() = Some(child);

                        let mut found_url = false;
                        if let Some(stdout) = stdout {
                            let reader = BufReader::new(stdout);
                            for line in reader.lines() {
                                match line {
                                    Ok(text) => {
                                        println!("[Sidecar] {}", text);
                                        // Capture startup URL: "dsh web: http://127.0.0.1:<port>/?token=<token>"
                                        if let Some(idx) = text.find("dsh web: ") {
                                            let url_str = text[idx + "dsh web: ".len()..].trim().to_string();
                                            if url_str.starts_with("http://") || url_str.starts_with("https://") {
                                                println!("[Tauri Desktop] Captured authenticated URL: {}", url_str);
                                                found_url = true;
                                                let target_url = if url_str.contains('?') {
                                                    format!("{}&desktop=1", url_str)
                                                } else {
                                                    format!("{}?desktop=1", url_str)
                                                };
                                                let handle = app_handle.clone();
                                                let handle_inner = app_handle.clone();

                                                let _ = handle.run_on_main_thread(move || {
                                                    if let Some(window) = handle_inner.get_webview_window("main") {
                                                        let _ = window.eval("window.dshDesktop = { protocolVersion: 1 };");
                                                        if let Ok(parsed_url) = target_url.parse::<tauri::Url>() {
                                                            let _ = window.navigate(parsed_url);
                                                        } else {
                                                            let eval_js = format!("window.location.replace('{}');", target_url);
                                                            let _ = window.eval(&eval_js);
                                                        }
                                                    }
                                                });
                                                break;
                                            }
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                        }
                        if !found_url {
                            show_error(&app_handle, "Sidecar process stopped unexpectedly before publishing Web URL.".to_string());
                        }
                    }
                    Err(err) => {
                        eprintln!("[Tauri Desktop] Failed to spawn sidecar child: {}", err);
                        show_error(&app_handle, format!("Failed to start {}: {}", program.display(), err));
                    }
                }
            });

            Ok(())
        })
        .on_window_event(move |_window, event| {
            if let WindowEvent::Destroyed = event {
                if let Some(mut child) = sidecar_child_window.lock().unwrap().take() {
                    println!("[Tauri Desktop] Window destroyed - killing sidecar process");
                    let _ = child.kill();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app_handle, event| {
            if let RunEvent::Exit = event {
                if let Some(mut child) = sidecar_child_exit.lock().unwrap().take() {
                    println!("[Tauri Desktop] Application exit - killing sidecar process");
                    let _ = child.kill();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::{launch_command, launch_file, opens_outside, page_port, read_launch_file, Launch};
    use std::ffi::OsString;
    use std::path::PathBuf;

    fn args(list: &[&str]) -> std::vec::IntoIter<OsString> {
        list.iter().map(OsString::from).collect::<Vec<_>>().into_iter()
    }

    #[test]
    fn the_argument_wins_over_the_file_inside_the_app() {
        let inside = std::env::temp_dir().join(format!("dsh-inside-{}.json", std::process::id()));
        assert_eq!(launch_file(args(&[]), Some(inside.clone())), None, "no file");
        std::fs::write(&inside, "{}").unwrap();
        assert_eq!(launch_file(args(&[]), Some(inside.clone())), Some((inside.clone(), vec![])));
        // Older versions of macOS add an argument of their own.
        assert_eq!(launch_file(args(&["-psn_0_1"]), Some(inside.clone())), Some((inside.clone(), vec![])));
        let given = launch_file(args(&["--launch", "/a b.json", "--patch", "x"]), Some(inside.clone()));
        assert_eq!(given, Some((PathBuf::from("/a b.json"), args(&["--patch", "x"]).collect())));
        assert_eq!(launch_file(args(&[]), None), None);
        std::fs::remove_file(inside).unwrap();
    }

    #[test]
    fn a_launch_file_that_cannot_be_used_names_itself() {
        let file = std::env::temp_dir().join(format!("dsh-launch-{}.json", std::process::id()));
        for text in ["", "{}", r#"{"command":[]}"#, r#"{"command":"dsh"}"#] {
            std::fs::write(&file, text).unwrap();
            assert!(read_launch_file(&file).unwrap_err().contains(file.to_str().unwrap()), "{text}");
        }
        std::fs::write(&file, r#"{"command":["dsh"],"later":1}"#).unwrap();
        assert_eq!(read_launch_file(&file), Ok(Launch { command: vec!["dsh".into()], env: Default::default(), title: None }));
        std::fs::remove_file(&file).unwrap();
        assert!(read_launch_file(&file).unwrap_err().contains(file.to_str().unwrap()), "missing");
    }

    #[test]
    fn the_command_keeps_its_order_and_the_current_directory() {
        let launch = Launch { command: vec!["dsh".into(), "a".into()], env: [("K".into(), "v".into())].into(), title: None };
        let cmd = launch_command(&launch, &[OsString::from("b c")], Some(PathBuf::from("/home/me")));
        assert_eq!(cmd.get_program(), "dsh");
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["a", "b c"]);
        assert_eq!(cmd.get_envs().collect::<Vec<_>>(), [("K".as_ref(), Some("v".as_ref()))]);
        // Tests run in the crate, not in the root of the disk.
        assert_eq!(cmd.get_current_dir(), None);
    }

    #[test]
    fn the_page_keeps_its_port_unless_it_is_taken() {
        let port = page_port("A test of the page's port");
        assert!((20_000..30_000).contains(&port));
        assert_eq!(page_port("A test of the page's port"), port);
        assert_ne!(page_port("Another product"), port);
        let _taken = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        assert_eq!(page_port("A test of the page's port"), 0);
    }

    #[test]
    fn only_web_and_mail_links_leave_the_app() {
        for (url, expected) in [
            ("https://example.com/a", true),
            ("http://localhost:3000/", true),
            ("mailto:someone@example.com", true),
            ("about:blank", false),
            ("file:///etc/hosts", false),
            ("javascript:alert(1)", false),
            ("vscode://file/etc/hosts", false),
        ] {
            assert_eq!(opens_outside(&url.parse().unwrap()), expected, "{url}");
        }
    }
}
