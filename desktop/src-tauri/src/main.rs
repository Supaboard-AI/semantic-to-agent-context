// The desktop shell: writes a temporary config, runs the compiled CLI (the `s2ac` sidecar) with
// secrets passed only as environment variables, streams its log lines to the window, and zips the
// output. The pipeline itself is the CLI's `build`, unchanged. Release builds update themselves
// from the GitHub releases feed (tauri.conf.json `plugins.updater`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Map};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_updater::UpdaterExt;
use zip::write::SimpleFileOptions;

#[derive(Deserialize)]
struct Source {
    id: String,
    platform: String,
    path: Option<String>,
    url: Option<String>,
    api_version: Option<String>,
    #[serde(default)]
    credentials: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Job {
    sources: Vec<Source>,
}

/// The last run's folder (kept so its output can be zipped; dropped, and deleted, on the next
/// run) and the running engine, so it can be cancelled.
#[derive(Default)]
struct Run {
    dir: Mutex<Option<tempfile::TempDir>>,
    child: Mutex<Option<CommandChild>>,
}

/// The update found at launch (its version, and whether it is ready: restart to use it, or the
/// error that stopped it) and, on Windows, the downloaded installer waiting for that restart.
#[derive(Default)]
struct Update {
    status: Mutex<Option<serde_json::Value>>,
    pending: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}

fn set_update(app: &AppHandle, value: serde_json::Value) {
    *app.state::<Update>().status.lock().unwrap() = Some(value.clone());
    let _ = app.emit("update", value);
}

/// Stops a running engine. Installing on Windows quits with `process::exit`, which skips the shell
/// plugin's own cleanup, and a running `s2ac.exe` can't be replaced.
fn stop_engine(app: &AppHandle) {
    if let Some(child) = app.state::<Run>().child.lock().unwrap().take() {
        let _ = child.kill();
    }
}

/// Downloads a newer release, if there is one. macOS and Linux install it in place at once. On
/// Windows installing runs the installer and quits the app straight away, so it waits for the
/// "Restart" click. A failed check (offline, say) is ignored: the next launch tries again; a failed
/// download or install is shown.
async fn update(app: AppHandle) -> tauri_plugin_updater::Result<()> {
    let handle = app.clone();
    let updater = app.updater_builder().on_before_exit(move || stop_engine(&handle)).build()?;
    let Some(update) = updater.check().await? else { return Ok(()) };
    let version = update.version.clone();
    set_update(&app, json!({ "version": version, "ready": false }));
    let result = async {
        let bytes = update.download(|_, _| {}, || {}).await?;
        if cfg!(windows) {
            *app.state::<Update>().pending.lock().unwrap() = Some((update, bytes));
        } else {
            update.install(&bytes)?;
        }
        Ok::<_, tauri_plugin_updater::Error>(())
    }
    .await;
    set_update(
        &app,
        match result {
            Ok(()) => json!({ "version": version, "ready": true }),
            Err(e) => json!({ "version": version, "error": e.to_string() }),
        },
    );
    Ok(())
}

/// The update state, for a window that loaded after the event was sent.
#[tauri::command]
fn update_status(state: State<'_, Update>) -> Option<serde_json::Value> {
    state.status.lock().unwrap().clone()
}

/// Restarts into the installed update. On Windows this runs the waiting installer, which quits the
/// app and opens it again once it is done.
#[tauri::command]
fn restart(app: AppHandle, state: State<'_, Update>) -> Result<(), String> {
    if let Some((update, bytes)) = state.pending.lock().unwrap().take() {
        update.install(bytes).map_err(err)?;
    }
    app.restart()
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Writes `<dir>/s2ac.config.json` (output to `<dir>/out`, always the context folder) and returns
/// its path with the environment holding the credentials. The file only names the variables.
fn write_config(job: &Job, dir: &Path) -> Result<(PathBuf, HashMap<String, String>), String> {
    let mut env = HashMap::new();
    let mut sources = Vec::new();
    for (i, s) in job.sources.iter().enumerate() {
        let mut credentials = Map::new();
        for (name, value) in &s.credentials {
            if value.trim().is_empty() {
                continue; // left out, so the engine names the missing field
            }
            let var = format!("S2AC_SECRET_{i}_{}", name.to_uppercase());
            env.insert(var.clone(), value.trim().to_string());
            credentials.insert(name.clone(), json!({ "env": var }));
        }
        let mut source = json!({ "id": s.id, "platform": s.platform, "credentials": credentials });
        if let Some(path) = &s.path {
            source["path"] = json!(path);
        }
        if let Some(url) = &s.url {
            source["url"] = json!(url.trim());
        }
        if let Some(version) = &s.api_version {
            source["api_version"] = json!(version);
        }
        sources.push(source);
    }
    let config = json!({
        "version": 1,
        "output": { "dir": dir.join("out"), "profile": "default" },
        "sources": sources,
    });
    let path = dir.join("s2ac.config.json");
    fs::write(&path, serde_json::to_vec_pretty(&config).map_err(err)?).map_err(err)?;
    Ok((path, env))
}

/// Runs one build and returns the engine's exit code (0 on success).
#[tauri::command]
async fn run_build(app: AppHandle, state: State<'_, Run>, job: Job) -> Result<i32, String> {
    let dir = tempfile::tempdir().map_err(err)?;
    let (config_path, env) = write_config(&job, dir.path())?;

    let (mut rx, child) = app
        .shell()
        .sidecar("s2ac")
        .map_err(err)?
        .args(["build", "--config", &config_path.to_string_lossy()])
        .envs(env)
        .current_dir(dir.path())
        .spawn()
        .map_err(err)?;
    *state.dir.lock().unwrap() = Some(dir);
    *state.child.lock().unwrap() = Some(child);

    let mut code = -1;
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                let text = String::from_utf8_lossy(&line).trim_end().to_string();
                let _ = app.emit("build-log", text);
            }
            CommandEvent::Error(e) => {
                let _ = app.emit("build-log", format!("error: {e}"));
            }
            CommandEvent::Terminated(status) => code = status.code.unwrap_or(-1),
            _ => {}
        }
    }
    state.child.lock().unwrap().take();
    Ok(code)
}

#[tauri::command]
fn cancel_build(state: State<'_, Run>) -> Result<(), String> {
    if let Some(child) = state.child.lock().unwrap().take() {
        child.kill().map_err(err)?;
    }
    Ok(())
}

/// Zips the last run's output to `dest`.
#[tauri::command]
fn save_zip(state: State<'_, Run>, dest: String) -> Result<(), String> {
    let guard = state.dir.lock().unwrap();
    let out = guard.as_ref().ok_or("nothing has been built yet")?.path().join("out");
    zip_dir(&out, Path::new(&dest))
}

fn zip_dir(out: &Path, dest: &Path) -> Result<(), String> {
    let mut zip = zip::ZipWriter::new(File::create(dest).map_err(err)?);
    add_dir(&mut zip, out, out)?;
    zip.finish().map_err(err)?;
    Ok(())
}

fn add_dir(zip: &mut zip::ZipWriter<File>, root: &Path, dir: &Path) -> Result<(), String> {
    let mut entries: Vec<_> = fs::read_dir(dir).map_err(err)?.flatten().collect();
    entries.sort_by_key(|e| e.path());
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            add_dir(zip, root, &path)?;
            continue;
        }
        let name = path.strip_prefix(root).map_err(err)?;
        let name = name.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        zip.start_file(name, SimpleFileOptions::default()).map_err(err)?;
        zip.write_all(&fs::read(&path).map_err(err)?).map_err(err)?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Run::default())
        .manage(Update::default())
        .setup(|app| {
            // ponytail: dev builds don't update themselves (they'd replace a debug binary).
            if !cfg!(debug_assertions) {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = update(handle).await;
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            run_build,
            cancel_build,
            save_zip,
            update_status,
            restart
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(url: &str, key: &str) -> Job {
        serde_json::from_value(json!({
            "sources": [{ "id": "metabase", "platform": "metabase", "url": url,
                          "credentials": { "api_key": key, "unused": "  " } }]
        }))
        .unwrap()
    }

    #[test]
    fn config_names_variables_and_never_holds_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let (path, env) = write_config(&job(" https://mb.test ", "mb_secret"), dir.path()).unwrap();
        let text = fs::read_to_string(path).unwrap();
        assert!(!text.contains("mb_secret"));
        assert!(text.contains("S2AC_SECRET_0_API_KEY") && !text.contains("UNUSED"));
        assert!(text.contains("\"url\": \"https://mb.test\"") && text.contains("\"profile\": \"default\""));
        assert_eq!(env.get("S2AC_SECRET_0_API_KEY").map(String::as_str), Some("mb_secret"));
    }

    /// The app's whole path against a live Metabase: config, engine, zip. Needs METABASE_URL and
    /// METABASE_API_KEY (see .env.local-metabase) and a built engine (`bun run engine`).
    #[test]
    #[ignore]
    fn live_metabase_build_and_zip() {
        let url = std::env::var("METABASE_URL").unwrap();
        let key = std::env::var("METABASE_API_KEY").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (config, env) = write_config(&job(&url, &key), dir.path()).unwrap();
        let triple = env!("TARGET_TRIPLE");
        let engine = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("binaries/s2ac-{triple}"));
        let output = std::process::Command::new(engine)
            .args(["build", "--config", &config.to_string_lossy()])
            .env_remove("METABASE_API_KEY")
            .envs(&env)
            .current_dir(dir.path())
            .output()
            .unwrap();
        let log = String::from_utf8_lossy(&output.stderr);
        println!("{log}");
        assert!(output.status.success(), "engine failed");

        let dest = dir.path().join("context.zip");
        zip_dir(&dir.path().join("out"), &dest).unwrap();
        let mut zip = zip::ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        let names: Vec<String> = zip.file_names().map(String::from).collect();
        for want in ["INDEX.md", "manifest.json", "glossary.md", "entities/metabase/orders.md"] {
            assert!(names.iter().any(|n| n == want), "{want} missing from {names:?}");
        }
        for i in 0..zip.len() {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut zip.by_index(i).unwrap(), &mut text).unwrap();
            assert!(!text.contains(&key), "API key in the zip");
        }
        println!("{} files in the zip", names.len());
    }
}
