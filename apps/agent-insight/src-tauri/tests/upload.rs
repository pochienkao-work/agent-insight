//! 上報佇列：以注入的傳送函式驗證（全部假資料）。
use agent_insight_lib::{category, db, identity::Identity, queries, scanner, sources, store, upload};
use chrono::Utc;
use serde_json::{json, Value};
use std::cell::RefCell;

fn id() -> Identity {
    Identity { os_user: "tester".into(), hostname: "TEST-PC".into() }
}

fn setup() -> (tempfile::TempDir, rusqlite::Connection) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("projects");
    std::fs::create_dir_all(root.join("p")).unwrap();
    let ts = db::iso(Utc::now());
    let mut text = String::new();
    for sid in ["s1", "s2"] {
        for v in [
            json!({"type":"user","sessionId":sid,"uuid":format!("u-{sid}"),"timestamp":ts,"cwd":"C:\\w","message":{"role":"user","content":"幫我除錯"}}),
            json!({"type":"assistant","sessionId":sid,"uuid":format!("a-{sid}"),"timestamp":ts,"message":{"id":format!("m-{sid}"),"role":"assistant","model":"demo",
                "usage":{"input_tokens":100,"output_tokens":10},
                "content":[{"type":"thinking","thinking":"LOCAL-THINKING"},{"type":"tool_use","id":format!("t-{sid}"),"name":"Read","input":{"file_path":"a"}}]}}),
            json!({"type":"user","sessionId":sid,"uuid":format!("r-{sid}"),"timestamp":ts,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":format!("t-{sid}"),"content":"LOCAL-RESULT"}]}}),
        ] {
            text += &(v.to_string() + "\n");
        }
    }
    std::fs::write(root.join("p").join("a.jsonl"), text).unwrap();
    let mut conn = db::open(&dir.path().join("a.db")).unwrap();
    for k in [store::KEEP_RESULTS_KEY, store::KEEP_THINKING_KEY] {
        db::set_setting(&conn, k, "2000-01-01T00:00:00.000Z").unwrap();
    }
    scanner::run_scan(&mut conn, &[(&sources::claude::ADAPTER, root)], &id(), false, &|| true, &|_, _, _| {}).unwrap();
    category::set_manual(&conn, "s1", Some("Research")).unwrap();
    (dir, conn)
}

fn count(c: &rusqlite::Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn pending(c: &rusqlite::Connection) -> i64 {
    count(c, "SELECT count(*) FROM outbox WHERE sent_at IS NULL")
}

fn run(conn: &mut rusqlite::Connection, outcome: impl Fn(&Value) -> upload::Outcome) -> (upload::Cycle, Vec<Value>) {
    let sent = RefCell::new(Vec::new());
    let cycle = upload::run(
        conn,
        &id(),
        &|b| {
            sent.borrow_mut().push(b.clone());
            outcome(b)
        },
        &|| true,
    )
    .unwrap();
    (cycle, sent.into_inner())
}

#[test]
fn sends_one_session_per_request_without_local_only_data() {
    let (_dir, mut conn) = setup();
    assert_eq!(count(&conn, "SELECT count(*) FROM tool_result") + count(&conn, "SELECT count(*) FROM thinking"), 4);
    let (cycle, sent) = run(&mut conn, |_| upload::Outcome::Sent);
    assert_eq!((cycle, sent.len(), pending(&conn)), (upload::Cycle::Idle, 2, 0));
    let text = serde_json::to_string(&sent).unwrap();
    for local in ["LOCAL-THINKING", "LOCAL-RESULT", "category", "Research", "thinking", "result"] {
        assert!(!text.contains(local), "不得送出 {local}");
    }
    let first = &sent[0];
    assert_eq!((first["schemaVersion"].as_i64(), first["hostname"].as_str()), (Some(1), Some("TEST-PC")));
    assert_eq!(first["sessions"][0]["isSubagent"], false);
    assert_eq!(first["messages"].as_array().unwrap().len(), 2);
    assert_eq!(first["messages"][1]["usage"]["input"], 100);
    // 沒有新異動就不再送
    assert_eq!(run(&mut conn, |_| upload::Outcome::Sent).1.len(), 0);
}

#[test]
fn transient_errors_back_off_and_resume() {
    let (_dir, mut conn) = setup();
    let before = pending(&conn);
    let (cycle, sent) = run(&mut conn, |_| upload::Outcome::Transient("無法連線".into()));
    assert_eq!((cycle, sent.len(), pending(&conn)), (upload::Cycle::Transient, 1, before));
    assert!(count(&conn, "SELECT count(*) FROM outbox WHERE attempts = 1 AND next_attempt_at IS NOT NULL") > 0);
    upload::retry_now(&conn).unwrap();
    assert_eq!(run(&mut conn, |_| upload::Outcome::Sent).1.len(), 2);
    assert_eq!(pending(&conn), 0);
    assert_eq!((upload::backoff_seconds(1), upload::backoff_seconds(4), upload::backoff_seconds(40)), (5, 40, 900));
}

#[test]
fn unauthorized_stops_and_rejected_session_is_set_aside() {
    let (_dir, mut conn) = setup();
    let before = pending(&conn);
    assert_eq!(run(&mut conn, |_| upload::Outcome::Unauthorized).0, upload::Cycle::Unauthorized);
    assert_eq!(pending(&conn), before);
    let (cycle, sent) = run(&mut conn, |b| {
        if b["sessions"][0]["sessionId"] == "s1" { upload::classify(409) } else { upload::Outcome::Sent }
    });
    assert_eq!((cycle, sent.len()), (upload::Cycle::Idle, 2));
    assert_eq!(pending(&conn), before / 2);
}

#[test]
fn changes_during_sending_stay_pending() {
    let (dir, mut conn) = setup();
    let other = rusqlite::Connection::open(dir.path().join("a.db")).unwrap();
    let cycle = upload::run(
        &mut conn,
        &id(),
        &|b| {
            let sid = b["sessions"][0]["sessionId"].as_str().unwrap();
            if count(&other, "SELECT max(dirty_seq) FROM outbox WHERE entity = 'session'") < 100 {
                other.execute("UPDATE outbox SET dirty_seq = 100 WHERE entity = 'session' AND entity_id = ?1", [sid]).unwrap();
            }
            upload::Outcome::Sent
        },
        &|| true,
    )
    .unwrap();
    assert_eq!(cycle, upload::Cycle::Idle);
    assert_eq!(pending(&conn), 0, "下一輪會把異動後的版本送出");
}

#[test]
fn pricing_sync_enables_cost_and_keeps_old_cache_on_bad_data() {
    let (_dir, mut conn) = setup();
    let cost = |c: &rusqlite::Connection| queries::stats::token_stats(c, "all", None).unwrap()["totals"].clone();
    assert_eq!(cost(&conn)["costAvailable"], false);
    let data = json!({"version":"v1","prices":[{"model":"demo","inputPerMtok":"10.000000","outputPerMtok":"100","cacheWritePerMtok":"0","cacheReadPerMtok":"0","currency":"USD","effectiveFrom":"2000-01-01T00:00:00.000Z"}],
        "aliases":[],"retention":{"detailDays":90}});
    upload::apply_pricing(&mut conn, &data).unwrap();
    assert!((cost(&conn)["costUsd"].as_f64().unwrap() - 0.004).abs() < 1e-9);
    assert_eq!(count(&conn, "SELECT detail_days FROM retention_setting"), 90);
    assert!(upload::apply_pricing(&mut conn, &json!({"prices":[{"model":1}],"aliases":[]})).is_err());
    assert_eq!(count(&conn, "SELECT count(*) FROM model_price_cache"), 1);
}

fn add_prompt(c: &rusqlite::Connection, sid: &str, external: &str) {
    c.execute(
        "INSERT INTO message (session_id, external_id, role, ts, sidechain, source) VALUES (?1, ?2, 'user', ?3, 0, 'claude-code')",
        [sid, external, db::iso(Utc::now()).as_str()],
    )
    .unwrap();
    store::mark_dirty(c, "message", &c.last_insert_rowid().to_string()).unwrap();
}

fn externals(batch: &Value) -> Vec<String> {
    batch["messages"].as_array().unwrap().iter().map(|m| m["externalId"].as_str().unwrap().to_string()).collect()
}

#[test]
fn too_large_message_is_set_aside_alone_and_not_resent_with_new_ones() {
    let (_dir, mut conn) = setup();
    // s1 的回覆永遠超過上限，其他資料照常送出
    let too_large = |b: &Value| if externals(b).iter().any(|e| e == "m-s1") { upload::Outcome::TooLarge } else { upload::Outcome::Sent };
    let (cycle, _) = run(&mut conn, too_large);
    assert_eq!((cycle, pending(&conn)), (upload::Cycle::Idle, 1), "只剩被擱置的那一筆");

    add_prompt(&conn, "s1", "later");
    upload::retry_now(&conn).unwrap();
    let (_, sent) = run(&mut conn, |_| upload::Outcome::Sent);
    assert_eq!(sent.iter().flat_map(externals).collect::<Vec<_>>(), vec!["later"]);
    assert_eq!(pending(&conn), 1);
}

#[test]
fn rejected_session_does_not_drag_new_messages() {
    let (_dir, mut conn) = setup();
    run(&mut conn, |b| if b["sessions"][0]["sessionId"] == "s1" { upload::classify(422) } else { upload::Outcome::Sent });
    add_prompt(&conn, "s1", "later");
    let (_, sent) = run(&mut conn, |_| upload::Outcome::Sent);
    assert_eq!(sent.iter().flat_map(externals).collect::<Vec<_>>(), vec!["later"]);
}

#[test]
fn pricing_fetch_tells_revoked_token_from_temporary_errors() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for status in ["401 Unauthorized", "403 Forbidden", "503 Service Unavailable"] {
            let mut s = listener.accept().unwrap().0;
            let _ = s.read(&mut [0u8; 4096]);
            write!(s, "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        }
    });
    let client = agent_insight_lib::gate::http_client().unwrap();
    let fetch = || upload::fetch_pricing(&client, &url, "t").unwrap_err();
    assert_eq!((fetch(), fetch()), (upload::Outcome::Unauthorized, upload::Outcome::Unauthorized));
    assert!(matches!(fetch(), upload::Outcome::Transient(_)));
    server.join().unwrap();
}

#[test]
fn large_backlog_is_sent_in_bounded_time() {
    let (_dir, mut conn) = setup();
    // 兩萬則待送訊息分散在兩個 session：查詢若退化成全表掃描會遠超過時限
    conn.execute_batch(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
         INSERT INTO message (session_id, external_id, role, ts, sidechain, source)
         SELECT CASE i % 2 WHEN 0 THEN 's1' ELSE 's2' END, 'bulk-' || i, 'user', '2026-12-31T00:00:00.000Z', 0, 'claude-code' FROM n;
         INSERT INTO outbox (entity, entity_id, dirty_seq) SELECT 'message', CAST(id AS TEXT), 1 FROM message WHERE external_id LIKE 'bulk-%';",
    )
    .unwrap();
    let started = std::time::Instant::now();
    let (_, sent) = run(&mut conn, |_| upload::Outcome::Sent);
    assert!(sent.len() >= 40);
    assert_eq!(pending(&conn), 0);
    assert!(started.elapsed().as_secs() < 30, "{:?}", started.elapsed());
}
