//! 對帳用：掃描同一份紀錄快照並輸出彙總（不含任何內容）。由 dev/reconcile/run.sh 呼叫。
use agent_insight_lib::{config::ScanConfig, db, gate, identity, queries, scanner, sources, upload};
use serde_json::{json, Value};

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let (db_path, am_json, out) = (&args[1], &args[2], &args[3]);
    let am: Value = serde_json::from_str(&std::fs::read_to_string(am_json)?)?;
    let mut conn = db::open(std::path::Path::new(db_path))?;
    for p in am["prices"].as_array().into_iter().flatten() {
        conn.execute(
            "INSERT OR IGNORE INTO model_price_cache VALUES (?1,?2,?3,?4,?5,?6,?7)",
            rusqlite::params![p["model"].as_str(), p["i"].as_f64(), p["o"].as_f64(), p["cw"].as_f64(), p["cr"].as_f64(), p["currency"].as_str(), p["f"].as_str()],
        )?;
    }
    let id = identity::current();
    let summary = scanner::run_scan(&mut conn, &sources::roots(&ScanConfig::default()), &id, true, &|| true, &|_, _, _| {})?;
    // 雙端去重驗收：掃描後把同一批資料上報到 Ingest Service
    if let (Ok(url), Ok(token)) = (std::env::var("RECON_INGEST_URL"), std::env::var("RECON_INGEST_TOKEN")) {
        let client = gate::http_client()?;
        let cycle = upload::run(&mut conn, &id, &|b| upload::send(&client, &url, &token, b), &|| true)?;
        let pending: i64 = conn.query_row("SELECT count(*) FROM outbox WHERE sent_at IS NULL", [], |r| r.get(0))?;
        let errors = queries::rows(&conn, "SELECT last_error AS error, count(*) AS n FROM outbox WHERE last_error IS NOT NULL GROUP BY 1", [])?;
        println!("上報：{cycle:?} 待送={pending} 錯誤={}", serde_json::to_string(&errors)?);
    }
    println!("計時 AgentInsight 掃描：{}ms", summary.duration_ms);
    let tables = queries::rows(
        &conn,
        "SELECT s.source,
           count(DISTINCT s.session_id) AS sessions,
           count(m.id) AS messages,
           count(m.id) FILTER (WHERE m.role='user' AND m.sidechain=0) AS prompts,
           count(m.id) FILTER (WHERE m.sidechain=1) AS sidechain,
           CAST(coalesce(sum(u.input_tokens+u.output_tokens+u.cache_creation_tokens+u.cache_read_tokens),0) AS TEXT) AS tokens,
           coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id)),0) AS tools,
           coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.file_path IS NOT NULL)),0) AS files,
           coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.skill_name IS NOT NULL)),0) AS skills,
           coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.action_kind IS NOT NULL)),0) AS actions,
           coalesce(sum((SELECT count(*) FROM message_part p WHERE p.message_id=m.id)),0) AS parts
         FROM session s LEFT JOIN message m ON m.session_id=s.session_id LEFT JOIN usage u ON u.message_id=m.id
         GROUP BY s.source ORDER BY s.source",
        [],
    )?;
    let keys = queries::rows(&conn, "SELECT s.source || '|' || p.folder_key || '|' || m.session_id || '|' || m.external_id AS k FROM message m JOIN session s ON s.session_id=m.session_id JOIN project p ON p.id=s.project_id ORDER BY 1", [])?;
    let tool_keys = queries::rows(&conn, "SELECT tool_use_id AS k FROM tool_call ORDER BY 1", [])?;
    let overview = queries::stats::overview(&conn, None)?;
    let all = queries::stats::token_stats(&conn, "all", None)?;
    let mut views = serde_json::Map::new();
    views.insert(
        "overview".into(),
        json!({"topProjects": overview["topProjects"], "hourly": overview["hourly"], "skills": overview["skills"], "noTokenSources": overview["noTokenSources"]}),
    );
    for range in ["today", "7d", "30d", "all"] {
        let t0 = std::time::Instant::now();
        views.insert(format!("專案統計.{range}"), queries::stats::project_stats(&conn, range, None, None)?);
        views.insert(format!("SKILL.{range}"), queries::stats::skill_stats(&conn, range, None)?);
        views.insert(format!("時段.{range}"), queries::stats::hourly_stats(&conn, range, None)?);
        println!("計時 AgentInsight 畫面查詢 {range}：{:?}", t0.elapsed());
    }
    std::fs::write(
        out,
        serde_json::to_string(&json!({
            "identity": {"osUser": id.os_user, "hostname": id.hostname},
            "failed": summary.files_failed,
            "views": views,
            "durationMs": summary.duration_ms,
            "tables": tables, "keys": keys, "toolKeys": tool_keys,
            "today": {"tokens": overview["tokens"], "bySource": overview["bySource"]},
            "allTime": all["totals"],
        }))?,
    )?;
    Ok(())
}
