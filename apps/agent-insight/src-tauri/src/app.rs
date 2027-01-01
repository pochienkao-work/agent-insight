//! Tauri 外殼：系統匣、單一執行個體、啟動閘門與指令。
use crate::{
    auth::Throttle,
    config::{self, Config},
    db,
    gate::{self, GateState},
    identity,
    queries::{self, sessions::SessionFilter},
    scanner, sources, store, upload,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{Receiver, Sender},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};

pub struct Gate {
    pub state: GateState,
    pub message: String,
    pub config: Option<Config>,
}

pub struct AppState {
    pub gate: Mutex<Gate>,
    pub throttle: Mutex<Throttle>,
    /// 通過管理者密碼後為 true，離開設定頁即上鎖
    pub admin_unlocked: AtomicBool,
    /// true＝忽略掃描進度全部重讀
    pub scan_tx: Mutex<Sender<bool>>,
    /// 喚醒上報執行緒
    pub upload_tx: Mutex<Sender<()>>,
    pub scan: Mutex<ScanStatus>,
    pub scanning: AtomicBool,
}

#[derive(serde::Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanStatus {
    pub running: bool,
    pub files_done: u64,
    pub files_total: u64,
    pub messages_new: u64,
    pub last_summary: Option<scanner::ScanSummary>,
    pub last_error: Option<String>,
}

/// 重新載入設定檔並向 Ingest Service 驗證
pub fn refresh_gate(app: &AppHandle) -> GateState {
    let (state, message, config) = match Config::load(&config::config_path()) {
        Err(e) => (GateState::Unconfigured, e, None),
        Ok(c) => {
            // blocking client 不能在非同步執行緒建立或釋放（指令跑在 tokio 上），一律另開執行緒
            let probe = std::thread::scope(|s| s.spawn(|| gate::probe(&c)).join()).unwrap_or(gate::Probe::Unreachable);
            match db::open(&config::db_path()).and_then(|conn| gate::resolve(&conn, &c, probe)) {
                Ok(s) => (s, String::new(), Some(c)),
                Err(e) => (GateState::Unconfigured, format!("Cannot open the local database: {e}"), None),
            }
        }
    };
    let app_state = app.state::<AppState>();
    let mut g = app_state.gate.lock().unwrap();
    let changed = g.state != state || g.message != message;
    let started_collecting = state.can_collect() && !g.state.can_collect();
    *g = Gate { state, message, config };
    let view = gate_view(&g);
    drop(g);
    if changed {
        let _ = app.emit("gate:changed", view);
    }
    if started_collecting {
        let _ = app_state.scan_tx.lock().unwrap().send(false);
    }
    if changed && state == GateState::Ready {
        // 連線恢復：立即補傳
        if let Ok(conn) = db::connect(&config::db_path()) {
            let _ = upload::retry_now(&conn);
        }
        let _ = app_state.upload_tx.lock().unwrap().send(());
    }
    state
}

fn gate_view(g: &Gate) -> Value {
    json!({ "state": g.state, "message": g.message, "canCollect": g.state.can_collect() })
}

fn ok(data: impl serde::Serialize) -> Value {
    json!({ "ok": true, "data": data })
}

fn fail(code: &str, message: impl std::fmt::Display) -> Value {
    json!({ "ok": false, "error": { "code": code, "message": message.to_string() } })
}

#[tauri::command]
fn get_gate(state: State<AppState>) -> Value {
    gate_view(&state.gate.lock().unwrap())
}

#[tauri::command]
async fn retry_gate(app: AppHandle) -> Value {
    blocking(move || {
        if let Ok(conn) = db::connect(&config::db_path()) {
            let _ = gate::clear_rejection(&conn);
        }
        refresh_gate(&app);
        gate_view(&app.state::<AppState>().gate.lock().unwrap())
    })
    .await
}

#[tauri::command]
async fn verify_admin_password(app: AppHandle, password: String) -> Value {
    blocking(move || check_admin_password(&app.state::<AppState>(), &password)).await
}

fn check_admin_password(state: &AppState, password: &str) -> Value {
    let Some(hash) = state.gate.lock().unwrap().config.as_ref().map(|c| c.admin.password_hash.clone()) else {
        return fail("VALIDATION", "Setup is incomplete; ask your administrator to configure the app");
    };
    match state.throttle.lock().unwrap().verify(password, &hash) {
        Ok(v) => {
            state.admin_unlocked.store(v, Ordering::SeqCst);
            ok(v)
        }
        Err(e) => fail("VALIDATION", e),
    }
}

/// 同步的 SQLite、scrypt 與讀檔一律在 blocking 執行緒執行：
/// 不帶 async 的指令會跑在主執行緒（畫面凍結），直接寫在 async 內則佔住 tokio worker
async fn blocking(f: impl FnOnce() -> Value + Send + 'static) -> Value {
    tauri::async_runtime::spawn_blocking(f).await.unwrap_or_else(|e| fail("INTERNAL", e))
}

fn query(f: impl FnOnce(&rusqlite::Connection) -> anyhow::Result<Value>) -> Value {
    match db::connect(&config::db_path()).and_then(|c| f(&c)) {
        Ok(v) => ok(v),
        Err(e) => fail("INTERNAL", e),
    }
}

#[tauri::command]
async fn get_overview(source: Option<String>) -> Value {
    blocking(move || query(|c| queries::stats::overview(c, source.as_deref()))).await
}
#[tauri::command]
async fn get_token_stats(range: String, source: Option<String>) -> Value {
    blocking(move || query(|c| queries::stats::token_stats(c, &range, source.as_deref()))).await
}
#[tauri::command]
async fn get_project_stats(range: String, source: Option<String>) -> Value {
    blocking(move || query(|c| queries::stats::project_stats(c, &range, None, source.as_deref()))).await
}
#[tauri::command]
async fn get_skill_stats(range: String, source: Option<String>) -> Value {
    blocking(move || query(|c| queries::stats::skill_stats(c, &range, source.as_deref()))).await
}
#[tauri::command]
async fn get_hourly_stats(range: String, source: Option<String>) -> Value {
    blocking(move || query(|c| queries::stats::hourly_stats(c, &range, source.as_deref()))).await
}
#[tauri::command]
async fn list_projects() -> Value {
    blocking(move || query(|c| Ok(queries::sessions::list_projects(c)?.into()))).await
}
#[tauri::command]
async fn list_sessions(filter: SessionFilter) -> Value {
    blocking(move || query(|c| Ok(queries::sessions::list_sessions(c, &filter)?.into()))).await
}
#[tauri::command]
async fn get_conversation(session_id: String) -> Value {
    blocking(move || query(|c| queries::sessions::conversation(c, &session_id))).await
}

/// category 為 null 代表改回自動判定
#[tauri::command]
async fn set_category(session_id: String, category: Option<String>) -> Value {
    blocking(move || {
        query(|c| {
            crate::category::set_manual(c, &session_id, category.as_deref())?;
            Ok(Value::Null)
        })
    })
    .await
}

#[tauri::command]
fn get_scan_status(state: State<AppState>) -> Value {
    ok(state.scan.lock().unwrap().clone())
}

#[tauri::command]
fn start_scan(state: State<AppState>, full: bool) -> Value {
    if !state.gate.lock().unwrap().state.can_collect() {
        return fail("BLOCKED", "Collection is blocked; complete setup first");
    }
    if state.scanning.load(Ordering::SeqCst) {
        return fail("BUSY", "A scan is already running; try again later");
    }
    let _ = state.scan_tx.lock().unwrap().send(full);
    ok(Value::Null)
}

/// 清空積壓的掃描訊號；任一要求全部重讀即回傳 true
fn drain(rx: &Receiver<bool>) -> bool {
    rx.try_iter().fold(false, |full, next| full | next)
}

/// 單一掃描執行緒：定時、閘門放行、手動觸發共用，不會同時掃描兩次
fn scan_loop(app: AppHandle, rx: Receiver<bool>) {
    let state = app.state::<AppState>();
    let mut full = false;
    loop {
        let config = {
            let g = state.gate.lock().unwrap();
            g.config.clone().filter(|_| g.state.can_collect())
        };
        let mut wait = std::time::Duration::from_secs(60);
        if let Some(config) = config {
            wait = std::time::Duration::from_secs(config.scan.interval_minutes * 60);
            full |= drain(&rx);
            state.scanning.store(true, Ordering::SeqCst);
            state.scan.lock().unwrap().running = true;
            let result = db::connect(&config::db_path()).and_then(|mut conn| {
                let allowed = || state.gate.lock().unwrap().state.can_collect();
                let progress = |done: u64, total: u64, new: u64| {
                    let status = {
                        let mut s = state.scan.lock().unwrap();
                        (s.files_done, s.files_total, s.messages_new) = (done, total, new);
                        s.clone()
                    };
                    if done % 20 == 0 || done == total {
                        let _ = app.emit("scan:progress", status);
                    }
                };
                scanner::run_scan(&mut conn, &sources::roots(&config.scan), &identity::current(), full, &allowed, &progress)
            });
            let succeeded = result.is_ok();
            let status = {
                let mut s = state.scan.lock().unwrap();
                s.running = false;
                match result {
                    Ok(summary) => (s.last_summary, s.last_error) = (Some(summary), None),
                    Err(e) => s.last_error = Some(e.to_string()),
                }
                s.clone()
            };
            state.scanning.store(false, Ordering::SeqCst);
            let _ = app.emit("scan:progress", status);
            let _ = app.emit("data:changed", ());
            let _ = state.upload_tx.lock().unwrap().send(());
            // 掃描期間累積的訊號合併處理：只有「全部重讀」需要再跑一次。失敗時保留訊號以便重試
            if succeeded && drain(&rx) {
                full = true;
                continue;
            }
        }
        full = rx.recv_timeout(wait).unwrap_or(false);
    }
}

#[tauri::command]
fn lock_admin(state: State<AppState>) {
    state.admin_unlocked.store(false, Ordering::SeqCst);
}

#[tauri::command]
async fn get_settings(app: AppHandle) -> Value {
    blocking(move || read_settings(&app)).await
}

fn read_settings(app: &AppHandle) -> Value {
    let state = app.state::<AppState>();
    if !state.admin_unlocked.load(Ordering::SeqCst) {
        return fail("VALIDATION", "Administrator password verification is required");
    }
    let (gate, config) = {
        let g = state.gate.lock().unwrap();
        (gate_view(&g), g.config.clone())
    };
    let dirs: Vec<Value> = config
        .as_ref()
        .map(|c| sources::roots(&c.scan).iter().map(|(a, d)| json!({ "source": a.id, "dir": d.to_string_lossy() })).collect())
        .unwrap_or_default();
    query(|c| {
        let policy = store::Policy::load(c)?;
        let days: i64 = c.query_row("SELECT detail_days FROM retention_setting WHERE id = 1", [], |r| r.get(0))?;
        let pending: i64 = c.query_row("SELECT count(*) FROM outbox WHERE sent_at IS NULL", [], |r| r.get(0))?;
        Ok(json!({
            "gate": gate,
            // 不回傳 Token
            "ingestUrl": config.as_ref().map(|c| c.ingest.base_url.clone()),
            "configPath": config::config_path().to_string_lossy(),
            "dbPath": config::db_path().to_string_lossy(),
            "scanIntervalMinutes": config.as_ref().map(|c| c.scan.interval_minutes),
            "sourceDirs": dirs,
            "keepToolResults": policy.results_since,
            "keepThinking": policy.thinking_since,
            "contentLimit": crate::privacy::LOCAL_CONTENT_LIMIT,
            "retentionDays": days,
            "pendingUploads": pending,
            "lastUploadAt": db::get_setting(c, "upload.lastAt")?,
            "lastUploadError": db::get_setting(c, "upload.lastError")?.filter(|v| !v.is_empty()),
            "pricingSyncedAt": db::get_setting(c, "pricing.syncedAt")?,
            "pricingVersion": db::get_setting(c, "pricing.version")?,
        }))
    })
}

/// kind：toolResults／thinking。開啟時須確認過風險說明
#[tauri::command]
async fn set_keep(app: AppHandle, kind: String, enabled: bool, acknowledged: bool) -> Value {
    blocking(move || change_keep(&app.state::<AppState>(), &kind, enabled, acknowledged)).await
}

fn change_keep(state: &AppState, kind: &str, enabled: bool, acknowledged: bool) -> Value {
    if !state.admin_unlocked.load(Ordering::SeqCst) {
        return fail("VALIDATION", "Administrator password verification is required");
    }
    if enabled && !acknowledged {
        return fail("VALIDATION", "Read and acknowledge the risk notice first");
    }
    let key = match kind {
        "toolResults" => store::KEEP_RESULTS_KEY,
        "thinking" => store::KEEP_THINKING_KEY,
        _ => return fail("VALIDATION", "Unknown setting"),
    };
    query(|c| {
        store::set_keep(c, key, enabled)?;
        Ok(Value::Null)
    })
}

#[tauri::command]
async fn get_source_gaps(app: AppHandle) -> Value {
    let codex = app.state::<AppState>().gate.lock().unwrap().config.as_ref().map(|c| c.scan.codex_dir.clone()).unwrap_or_default();
    blocking(move || ok(crate::gaps::detect(&codex))).await
}

#[tauri::command]
fn get_user_info(app: AppHandle) -> Value {
    let id = identity::current();
    ok(json!({ "hostname": id.hostname, "osUser": id.os_user, "version": app.package_info().version.to_string() }))
}

/// 背景上報與單價同步：與掃描、畫面分開，網路慢不影響採集
fn upload_loop(app: AppHandle, rx: Receiver<()>) {
    const PRICING_EVERY: Duration = Duration::from_secs(3600);
    let mut priced: Option<(Instant, String)> = None;
    loop {
        let config = {
            let state = app.state::<AppState>();
            let g = state.gate.lock().unwrap();
            (g.state == GateState::Ready).then(|| g.config.clone()).flatten()
        };
        if let Some(c) = config {
            match upload_cycle(&app, &c, &mut priced, PRICING_EVERY) {
                Ok(upload::Cycle::Idle) => {}
                Ok(upload::Cycle::Unauthorized) => {
                    if let Ok(conn) = db::connect(&config::db_path()) {
                        let _ = gate::reject(&conn, &c);
                    }
                    refresh_gate(&app);
                }
                Ok(upload::Cycle::Transient) => {
                    refresh_gate(&app);
                }
                Err(e) => eprintln!("Upload failed: {e}"),
            }
        }
        let _ = rx.recv_timeout(Duration::from_secs(15));
        while rx.try_recv().is_ok() {}
    }
}

fn upload_cycle(app: &AppHandle, c: &Config, priced: &mut Option<(Instant, String)>, every: Duration) -> anyhow::Result<upload::Cycle> {
    let client = gate::http_client()?;
    let mut conn = db::connect(&config::db_path())?;
    let (url, token) = (&c.ingest.base_url, &c.ingest.api_token);
    let fingerprint = c.fingerprint();
    if priced.as_ref().is_none_or(|(at, fp)| at.elapsed() >= every || *fp != fingerprint) {
        // 單價同步失敗不影響上報
        match upload::fetch_pricing(&client, url, token) {
            // Token 被撤銷時即使沒有待送資料也要立刻阻擋
            Err(upload::Outcome::Unauthorized) => return Ok(upload::Cycle::Unauthorized),
            Err(e) => eprintln!("{e:?}"),
            Ok(data) => match upload::apply_pricing(&mut conn, &data) {
                Ok(()) => {
                    *priced = Some((Instant::now(), fingerprint));
                    let _ = app.emit("data:changed", ());
                }
                Err(e) => eprintln!("{e}"),
            },
        }
    }
    let state = app.state::<AppState>();
    upload::run(&mut conn, &identity::current(), &|b| upload::send(&client, url, token, b), &|| state.gate.lock().unwrap().state == GateState::Ready)
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "show", "Show window", true, None::<&str>)?,
            &MenuItem::with_id(app, "hide", "Hide window", true, None::<&str>)?,
            &MenuItem::with_id(app, "scan", "Scan now", true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
        ],
    )?;
    TrayIconBuilder::with_id("main")
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
        .tooltip("Agent Insight")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "show" => show_main(app),
            "hide" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            "scan" => {
                let state = app.state::<AppState>();
                if state.gate.lock().unwrap().state.can_collect() && !state.scanning.load(Ordering::SeqCst) {
                    let _ = state.scan_tx.lock().unwrap().send(false);
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let (scan_tx, scan_rx) = std::sync::mpsc::channel();
    let (upload_tx, upload_rx) = std::sync::mpsc::channel();
    tauri::Builder::default()
        // 必須最先註冊：第二個執行個體只喚起既有視窗
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .manage(AppState {
            gate: Mutex::new(Gate { state: GateState::Unverified, message: "Verifying configuration…".into(), config: None }),
            throttle: Mutex::new(Throttle::default()),
            admin_unlocked: AtomicBool::new(false),
            scan_tx: Mutex::new(scan_tx),
            upload_tx: Mutex::new(upload_tx),
            scan: Mutex::new(ScanStatus::default()),
            scanning: AtomicBool::new(false),
        })
        .setup(move |app| {
            gate::clear_rejection(&db::open(&config::db_path())?)?;
            let upload_handle = app.handle().clone();
            std::thread::spawn(move || upload_loop(upload_handle, upload_rx));
            build_tray(app.handle())?;
            let scanner_handle = app.handle().clone();
            std::thread::spawn(move || scan_loop(scanner_handle, scan_rx));
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                let state = refresh_gate(&handle);
                let wait = if state == GateState::Ready { 300 } else { 30 };
                std::thread::sleep(std::time::Duration::from_secs(wait));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // 關閉視窗時常駐系統匣
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_gate, retry_gate, verify_admin_password,
            get_overview, get_token_stats, get_project_stats, get_skill_stats, get_hourly_stats,
            list_projects, list_sessions, get_conversation, get_scan_status, start_scan,
            lock_admin, get_settings, set_keep, get_source_gaps, get_user_info, set_category
        ])
        .run(tauri::generate_context!())
        .expect("Agent Insight failed to start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drains_queued_scan_requests_and_keeps_full() {
        let (tx, rx) = std::sync::mpsc::channel();
        for full in [false, true, false] {
            tx.send(full).unwrap();
        }
        assert!(drain(&rx));
        assert!(rx.try_recv().is_err());
        tx.send(false).unwrap();
        assert!(!drain(&rx));
    }
}
