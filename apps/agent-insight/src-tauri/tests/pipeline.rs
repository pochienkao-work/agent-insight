//! 以合成紀錄檔驗證：掃描 → 寫入 → 查詢（全部假資料）。
use agent_insight_lib::{category, db, identity::Identity, queries, scanner, sources, store};
use chrono::{Duration, Utc};
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;

fn id() -> Identity {
    Identity { os_user: "tester".into(), hostname: "TEST-PC".into() }
}

fn line(v: Value) -> String {
    v.to_string() + "\n"
}

fn prompt(sid: &str, uuid: &str, ts: &str, text: &str) -> String {
    line(json!({"type":"user","sessionId":sid,"uuid":uuid,"timestamp":ts,"cwd":"C:\\work\\demo","message":{"role":"user","content":text}}))
}

fn reply(sid: &str, mid: &str, ts: &str, sidechain: bool, command: &str) -> String {
    line(json!({"type":"assistant","sessionId":sid,"uuid":format!("u-{mid}"),"timestamp":ts,"cwd":"C:\\work\\demo","isSidechain":sidechain,
        "message":{"id":mid,"role":"assistant","model":"m-priced","usage":{"input_tokens":100,"output_tokens":50},
        "content":[{"type":"text","text":"完成"},{"type":"tool_use","id":format!("t-{mid}"),"name":"Bash","input":{"command":command}}]}}))
}

fn scan(conn: &mut rusqlite::Connection, root: &Path, full: bool) -> scanner::ScanSummary {
    let roots = [(&sources::claude::ADAPTER, root.to_path_buf())];
    scanner::run_scan(conn, &roots, &id(), full, &|| true, &|_, _, _| {}).unwrap()
}

fn count(conn: &rusqlite::Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn first_scan_imports_history_idempotently_with_180_day_boundary() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("C--work-demo")).unwrap();
    let now = db::iso(Utc::now());
    let old = db::iso(Utc::now() - Duration::days(181));
    let recent_edge = db::iso(Utc::now() - Duration::days(179));
    let file = root.join("C--work-demo").join("a.jsonl");
    std::fs::write(
        &file,
        prompt("s1", "p-old", &old, "很舊的提問")
            + &reply("s1", "m-old", &old, false, "echo old-command")
            + &prompt("s2", "p-edge", &recent_edge, "邊界內")
            + &reply("s2", "m-edge", &recent_edge, false, "echo edge-command")
            + &prompt("s3", "p-now", &now, "請用金鑰 sk-abcdefghijklmnop1234 執行測試")
            + &reply("s3", "m-now", &now, false, "cargo test --token sekret123456")
            + &reply("s3", "m-side", &now, true, "ls"),
    )
    .unwrap();

    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    let first = scan(&mut conn, &root, false);
    assert_eq!((first.files_failed, first.stats.messages_new, first.stats.prompts_new), (0, 7, 3));

    // 超過 180 天：保留對話與工具名稱，但不收指令參數
    let input = |t: &str| conn.query_row("SELECT input_text FROM tool_call WHERE tool_use_id = ?1", [t], |r| r.get::<_, Option<String>>(0)).unwrap();
    assert_eq!(input("t-m-old"), None);
    assert_eq!(input("t-m-edge").as_deref(), Some("echo edge-command"));
    assert!(!input("t-m-now").unwrap().contains("sekret123456"));
    assert_eq!(count(&conn, "SELECT count(*) FROM message_part WHERE content LIKE '%sk-abc%'"), 0);
    assert_eq!(count(&conn, "SELECT count(*) FROM message_part"), 7);
    assert_eq!(count(&conn, "SELECT count(*) FROM tool_result") + count(&conn, "SELECT count(*) FROM thinking"), 0);
    assert_eq!(count(&conn, "SELECT count(*) FROM outbox WHERE entity = 'message'"), 7);

    // 重掃不重複，也不重新排入上報
    conn.execute("UPDATE outbox SET sent_at = 'x'", []).unwrap();
    let again = scan(&mut conn, &root, true);
    assert_eq!((again.stats.messages_new, again.stats.parts_new, again.stats.usage_new, again.stats.tool_calls_new), (0, 0, 0, 0));
    assert_eq!(count(&conn, "SELECT count(*) FROM outbox WHERE sent_at IS NULL"), 0);
    assert_eq!(scan(&mut conn, &root, false).files_unchanged, 1);

    // 增量：只讀新增的行；未寫完的一行不處理
    let mut f = std::fs::OpenOptions::new().append(true).open(&file).unwrap();
    let next = prompt("s3", "p-new", &db::iso(Utc::now()), "追加");
    f.write_all(next.as_bytes()).unwrap();
    f.write_all(b"{\"type\":\"user\",\"sessionId\":\"s3\"").unwrap();
    drop(f);
    let inc = scan(&mut conn, &root, false);
    assert_eq!((inc.stats.messages_new, inc.stats.invalid_lines), (1, 0));

    // 今日總覽：sidechain 不算提問；缺單價顯示為不可用而非 0
    let o = queries::stats::overview(&conn, None).unwrap();
    assert_eq!(o["bySource"][0]["prompts"], 2);
    assert_eq!(o["tokens"]["messages"], 2);
    assert_eq!(o["tokens"]["total"], 300);
    assert_eq!(o["tokens"]["costAvailable"], false);
    assert_eq!(o["tokens"]["unpricedMessages"], 2);

    conn.execute("INSERT INTO model_price_cache VALUES ('m-priced', 10, 20, 0, 0, 'USD', '2000-01-01T00:00:00.000Z')", []).unwrap();
    let t = queries::stats::token_stats(&conn, "today", None).unwrap();
    assert!((t["totals"]["costUsd"].as_f64().unwrap() - 0.004).abs() < 1e-9);
    assert_eq!(t["totals"]["costIncomplete"], false);

    // 單價對應只算估算，不併入實測
    conn.execute("DELETE FROM model_price_cache", []).unwrap();
    conn.execute("INSERT INTO model_price_cache VALUES ('other', 10, 20, 0, 0, 'USD', '2000-01-01T00:00:00.000Z')", []).unwrap();
    conn.execute("INSERT INTO model_alias_cache VALUES ('m-priced', 'other', '2000-01-01T00:00:00.000Z')", []).unwrap();
    let t = queries::stats::token_stats(&conn, "today", None).unwrap();
    assert_eq!((t["totals"]["estimatedMessages"].as_i64(), t["totals"]["costUsd"].as_f64()), (Some(2), Some(0.0)));
    assert!(t["totals"]["estimatedCostUsd"].as_f64().unwrap() > 0.0);
    assert_eq!(store::Policy::load(&conn).unwrap().results_since, None);
}

#[test]
fn keep_settings_are_off_by_default_only_forward_truncated_and_expiring() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("p")).unwrap();
    let file = root.join("p").join("a.jsonl");
    let turn = |mid: &str, ts: &str, thinking: &str, result: &str| {
        line(json!({"type":"assistant","sessionId":"s","uuid":format!("u-{mid}"),"timestamp":ts,"message":{"id":mid,"role":"assistant","model":"m",
            "content":[{"type":"thinking","thinking":thinking},{"type":"tool_use","id":format!("t-{mid}"),"name":"Read","input":{"file_path":"a"}}]}}))
            + &line(json!({"type":"user","sessionId":"s","uuid":format!("r-{mid}"),"timestamp":ts,
                "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":format!("t-{mid}"),"content":result}]}}))
    };
    std::fs::write(&file, turn("before", &db::iso(Utc::now() - Duration::hours(1)), "啟用前想法", "啟用前結果")).unwrap();
    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    scan(&mut conn, &root, false);
    let local = |c: &rusqlite::Connection| (count(c, "SELECT count(*) FROM tool_result"), count(c, "SELECT count(*) FROM thinking"));
    assert_eq!(local(&conn), (0, 0));

    store::set_keep(&conn, store::KEEP_RESULTS_KEY, true).unwrap();
    store::set_keep(&conn, store::KEEP_THINKING_KEY, true).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    conn.execute("UPDATE outbox SET sent_at = 'x'", []).unwrap();
    scan(&mut conn, &root, true);
    assert_eq!(local(&conn), (0, 0), "不回補");

    let long = "password=Hunter2xyz ".to_string() + &"長".repeat(20_000);
    let mut f = std::fs::OpenOptions::new().append(true).open(&file).unwrap();
    f.write_all(turn("after", &db::iso(Utc::now()), "新想法", &long).as_bytes()).unwrap();
    f.write_all(turn("empty", &db::iso(Utc::now()), "", "ok").as_bytes()).unwrap();
    drop(f);
    scan(&mut conn, &root, false);
    assert_eq!(local(&conn), (2, 1));
    let (content, truncated): (String, bool) = conn.query_row("SELECT content, truncated FROM tool_result WHERE tool_use_id = 't-after'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((content.chars().count(), truncated), (10_000, true));
    assert!(!content.contains("Hunter2xyz"));
    let state = |m: &str| conn.query_row("SELECT thinking_state FROM message WHERE external_id = ?1", [m], |r| r.get::<_, Option<String>>(0)).unwrap();
    assert_eq!((state("before"), state("after"), state("empty")), (None, Some("captured".into()), Some("not_provided".into())));
    // 工具結果與 thinking 永遠不進 outbox
    assert_eq!(count(&conn, "SELECT count(*) FROM outbox WHERE entity NOT IN ('session','message')"), 0);

    store::set_keep(&conn, store::KEEP_RESULTS_KEY, false).unwrap();
    store::set_keep(&conn, store::KEEP_THINKING_KEY, false).unwrap();
    let mut f = std::fs::OpenOptions::new().append(true).open(&file).unwrap();
    f.write_all(turn("off", &db::iso(Utc::now()), "關閉後", "關閉後").as_bytes()).unwrap();
    drop(f);
    scan(&mut conn, &root, false);
    assert_eq!(local(&conn), (2, 1));

    // 到期只清內容，事件與統計保留
    conn.execute("UPDATE message SET ts = '2000-01-01T00:00:00.000Z' WHERE external_id = 'after'", []).unwrap();
    store::purge_expired(&conn, &store::Policy::load(&conn).unwrap()).unwrap();
    assert_eq!(count(&conn, "SELECT count(*) FROM tool_result WHERE content IS NULL"), 1);
    assert_eq!(count(&conn, "SELECT count(*) FROM thinking WHERE content IS NULL"), 1);
    assert_eq!(count(&conn, "SELECT count(*) FROM tool_call"), 4);
    assert_eq!(count(&conn, "SELECT count(*) FROM message WHERE thinking_state = 'expired'"), 1);
}

#[test]
fn categories_are_single_local_and_manual_choice_survives_rescans() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("p")).unwrap();
    let file = root.join("p").join("a.jsonl");
    let prompt = |uuid: &str, sid: &str, text: &str| {
        line(json!({"type":"user","sessionId":sid,"uuid":uuid,"timestamp":db::iso(Utc::now()),"cwd":"C:\\w","message":{"role":"user","content":text}}))
    };
    std::fs::write(&file, prompt("u1", "debug", "幫我除錯這個 bug") + &prompt("u2", "plain", "你好")).unwrap();
    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    scan(&mut conn, &root, false);
    let get = |c: &rusqlite::Connection, s: &str| {
        c.query_row("SELECT category, category_method, category_locked FROM session WHERE session_id = ?1", [s], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, bool>(2)?))
        })
        .unwrap()
    };
    let auto = |c: &str| (Some(c.to_string()), Some("rule".to_string()), false);
    assert_eq!(get(&conn, "debug"), auto("Debugging"));
    assert_eq!(get(&conn, "plain"), (None, Some("rule".into()), false));

    conn.execute("UPDATE outbox SET sent_at = 'x'", []).unwrap();
    category::set_manual(&conn, "debug", Some("Research")).unwrap();
    assert_eq!(count(&conn, "SELECT count(*) FROM outbox WHERE sent_at IS NULL"), 0, "類別不上報");
    assert!(category::set_manual(&conn, "debug", Some("亂填")).is_err());

    let mut f = std::fs::OpenOptions::new().append(true).open(&file).unwrap();
    f.write_all(prompt("u3", "debug", "再除錯一次").as_bytes()).unwrap();
    drop(f);
    scan(&mut conn, &root, false);
    scan(&mut conn, &root, true);
    assert_eq!(get(&conn, "debug"), (Some("Research".into()), Some("manual".into()), true));

    let filter = |c: &str| {
        queries::sessions::list_sessions(&conn, &queries::sessions::SessionFilter { category: Some(c.into()), ..Default::default() })
            .unwrap()
            .iter()
            .map(|s| s["sessionId"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(filter("Research"), vec!["debug"]);
    let by_project = |id: i64| queries::sessions::list_sessions(&conn, &queries::sessions::SessionFilter { project_id: Some(id), ..Default::default() }).unwrap().len();
    assert_eq!((by_project(count(&conn, "SELECT project_id FROM session LIMIT 1")), by_project(999)), (2, 0));
    assert_eq!(filter("Unclassified"), vec!["plain"]);

    category::set_manual(&conn, "debug", None).unwrap();
    assert_eq!(get(&conn, "debug"), auto("Debugging"));
}

#[test]
fn incremental_scan_only_reclassifies_changed_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("p")).unwrap();
    let now = db::iso(Utc::now());
    std::fs::write(root.join("p").join("a.jsonl"), prompt("a", "u1", &now, "幫我除錯這個 bug")).unwrap();
    std::fs::write(root.join("p").join("b.jsonl"), prompt("b", "u2", &now, "幫我除錯這個 bug")).unwrap();
    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    scan(&mut conn, &root, false);
    let get = |c: &rusqlite::Connection, s: &str| c.query_row("SELECT category FROM session WHERE session_id = ?1", [s], |r| r.get::<_, Option<String>>(0)).unwrap();
    conn.execute("UPDATE session SET category = 'sentinel'", []).unwrap();
    let mut f = std::fs::OpenOptions::new().append(true).open(root.join("p").join("a.jsonl")).unwrap();
    f.write_all(prompt("a", "u3", &now, "再除錯一次").as_bytes()).unwrap();
    drop(f);
    scan(&mut conn, &root, false);
    assert_eq!((get(&conn, "a"), get(&conn, "b")), (Some("Debugging".into()), Some("sentinel".into())));
    scan(&mut conn, &root, true);
    assert_eq!(get(&conn, "b"), Some("Debugging".into()));
}

#[test]
fn titles_fill_once_custom_stays_and_session_without_time_is_viewable() {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("a.db")).unwrap();
    let identity = id();
    let ctx = store::Ctx { source: "claude-code", folder_key: "p", subagent_file: false, identity: &identity };
    let policy = store::Policy::load(&conn).unwrap();
    let title = |text: &str, custom: bool| {
        store::ingest(&conn, &ctx, vec![sources::Event::Title { session_id: "s".into(), title: text.into(), custom }], &policy).unwrap();
    };
    let current = || conn.query_row("SELECT title FROM session WHERE session_id = 's'", [], |r| r.get::<_, Option<String>>(0)).unwrap();
    let pending = || count(&conn, "SELECT count(*) FROM outbox WHERE sent_at IS NULL");
    // 先建立沒有標題的 session，之後的 AI 標題必須寫得進去
    store::ingest(&conn, &ctx, vec![sources::Event::Title { session_id: "s".into(), title: "AI 標題".into(), custom: false }], &policy).unwrap();
    conn.execute("UPDATE session SET title = NULL, title_origin = NULL", []).unwrap();
    title("AI 標題", false);
    assert_eq!(current().as_deref(), Some("AI 標題"));
    title("自訂", true);
    conn.execute("UPDATE outbox SET sent_at = 'x'", []).unwrap();
    title("另一個 AI 標題", false);
    assert_eq!((current().as_deref(), pending()), (Some("自訂"), 0));

    // 只有標題、沒有時間的 session 仍能開啟對話
    let conversation = queries::sessions::conversation(&conn, "s").unwrap();
    assert_eq!(conversation["session"]["sessionId"], "s");
}

#[test]
fn expired_content_loses_truncated_flag() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("p")).unwrap();
    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    std::fs::write(root.join("p").join("a.jsonl"), reply("s", "m", &db::iso(Utc::now()), false, "ls")).unwrap();
    scan(&mut conn, &root, false);
    conn.execute("INSERT INTO tool_result (tool_use_id, content, truncated, is_error, captured_at) VALUES ('t-m', '長內容', 1, 0, 'x')", []).unwrap();
    conn.execute("INSERT INTO thinking (message_id, line_uuid, content, truncated) SELECT id, 'u', '想法', 1 FROM message", []).unwrap();
    conn.execute("UPDATE message SET ts = '2000-01-01T00:00:00.000Z'", []).unwrap();
    let flags = |c: &rusqlite::Connection| {
        let v = queries::sessions::conversation(c, "s").unwrap();
        (v["messages"][0]["toolCalls"][0]["truncated"].clone(), v["messages"][0]["thinking"][0]["truncated"].clone())
    };
    assert_eq!(flags(&conn), (json!(0), json!(0)), "尚未清除但已過期");
    store::purge_expired(&conn, &store::Policy::load(&conn).unwrap()).unwrap();
    assert_eq!(count(&conn, "SELECT (SELECT sum(truncated) FROM tool_result) + (SELECT sum(truncated) FROM thinking)"), 0);
}
