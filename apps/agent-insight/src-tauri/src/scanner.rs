//! 掃描各來源紀錄檔。不建立基準線：第一次執行就匯入全部既有紀錄；之後只讀新增或變動的部分。
use crate::db;
use crate::identity::Identity;
use crate::sources::{Adapter, ReadMode, SourceFile};
use crate::store::{self, Ctx, IngestStats, Policy};
use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    /// import＝忽略掃描進度全部重讀
    pub mode: &'static str,
    pub files_total: u64,
    pub files_with_new_data: u64,
    pub files_unchanged: u64,
    pub files_failed: u64,
    pub errors: Vec<ScanError>,
    pub stats: IngestStats,
    pub started_at: String,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone)]
pub struct ScanError {
    pub file: String,
    pub message: String,
}

const CHUNK: usize = 4 * 1024 * 1024;
const MAX_CHUNK: usize = 128 * 1024 * 1024;

struct State {
    size: u64,
    offset: u64,
    stamp: Option<i64>,
}

fn save_state(conn: &Connection, source: &str, f: &SourceFile, offset: u64, stamp: Option<i64>, error: Option<&str>) -> Result<()> {
    conn.execute(
        "INSERT INTO scan_state (file_path, source, size_bytes, byte_offset, stamp, last_scan_at, last_error) VALUES (?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT (file_path) DO UPDATE SET source = excluded.source, size_bytes = excluded.size_bytes, byte_offset = excluded.byte_offset,
           stamp = excluded.stamp, last_scan_at = excluded.last_scan_at, last_error = excluded.last_error",
        params![f.path.to_string_lossy(), source, f.size, offset, stamp, db::now_iso(), error],
    )?;
    Ok(())
}

fn scan_lines(conn: &mut Connection, a: &Adapter, f: &SourceFile, id: &Identity, policy: &Policy, start: u64, stats: &mut IngestStats) -> Result<u64> {
    let parse = a.parse_line.context("Line parser missing")?;
    let mut file = std::fs::File::open(&f.path)?;
    // 以開檔當下大小為準，避免追不上持續寫入的檔案
    let size = file.metadata()?.len();
    let mut offset = start;
    let mut chunk = CHUNK;
    while offset < size {
        let len = chunk.min((size - offset) as usize);
        let mut buf = vec![0u8; len];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut buf)?;
        let Some(nl) = buf.iter().rposition(|&b| b == b'\n') else {
            if offset + len as u64 >= size {
                break; // 尚未寫完的一行
            }
            if chunk >= MAX_CHUNK {
                bail!("A single line exceeds the size limit");
            }
            chunk *= 2;
            continue;
        };
        chunk = CHUNK;
        let text = String::from_utf8_lossy(&buf[..=nl]);
        let events = text.lines().flat_map(parse).collect();
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let ctx = Ctx { source: a.id, folder_key: &f.group_key, subagent_file: f.subagent, identity: id };
        stats.add(&store::ingest(&tx, &ctx, events, policy)?);
        offset += nl as u64 + 1;
        save_state(&tx, a.id, f, offset, Some(f.stamp), None)?;
        tx.commit()?;
    }
    Ok(offset)
}

fn scan_whole(conn: &mut Connection, a: &Adapter, f: &SourceFile, id: &Identity, policy: &Policy, stats: &mut IngestStats) -> Result<u64> {
    let parse = a.parse_file.context("File parser missing")?;
    let raw = std::fs::read(&f.path)?;
    let compressed = f.path.extension().is_some_and(|e| e == "zst");
    let (content, offset) = if compressed {
        (zstd::decode_all(raw.as_slice())?, f.size)
    } else {
        // 檔尾尚未寫完的一行下次再讀
        let end = raw.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        (raw[..end].to_vec(), end as u64)
    };
    let parsed = parse(&content, f);
    let folder = parsed.group_key.as_deref().unwrap_or(if f.group_key.is_empty() { "(unknown)" } else { &f.group_key });
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let ctx = Ctx { source: a.id, folder_key: folder, subagent_file: f.subagent, identity: id };
    stats.add(&store::ingest(&tx, &ctx, parsed.events, policy)?);
    save_state(&tx, a.id, f, offset, (!parsed.incomplete).then_some(f.stamp), None)?;
    tx.commit()?;
    Ok(offset)
}

/// `full`＝忽略掃描進度全部重讀（寫入冪等）。`allowed` 回傳 false 時中止（設定或 Token 失效）。
pub fn run_scan(
    conn: &mut Connection,
    roots: &[(&'static Adapter, PathBuf)],
    id: &Identity,
    full: bool,
    allowed: &dyn Fn() -> bool,
    progress: &dyn Fn(u64, u64, u64),
) -> Result<ScanSummary> {
    let started = std::time::Instant::now();
    let mut summary = ScanSummary { mode: if full { "import" } else { "incremental" }, started_at: db::now_iso(), ..Default::default() };
    let policy = Policy::load(conn)?;
    store::purge_expired(conn, &policy)?;

    let mut seen = HashSet::new();
    let plan: Vec<(&Adapter, Vec<SourceFile>)> = roots
        .iter()
        .map(|(a, root)| (*a, (a.discover)(root).into_iter().filter(|f| seen.insert(f.path.clone())).collect()))
        .collect();
    summary.files_total = plan.iter().map(|p| p.1.len() as u64).sum();

    let mut done = 0;
    for (adapter, files) in plan {
        for f in files {
            if !allowed() {
                bail!("Configuration or token is no longer valid; scan stopped");
            }
            done += 1;
            let state = conn
                .query_row("SELECT size_bytes, byte_offset, stamp FROM scan_state WHERE file_path = ?1", [f.path.to_string_lossy()], |r| {
                    Ok(State { size: r.get(0)?, offset: r.get(1)?, stamp: r.get(2)? })
                })
                .optional()?;
            let mut start = 0;
            if let Some(s) = state.as_ref().filter(|_| !full) {
                if s.size == f.size && s.stamp == Some(f.stamp) {
                    summary.files_unchanged += 1;
                    progress(done, summary.files_total, summary.stats.messages_new);
                    continue;
                }
                // 檔案變小代表被改寫，從頭重讀
                start = if f.size < s.offset { 0 } else { s.offset };
            }
            let policy = Policy::load(conn)?;
            let mut stats = IngestStats::default();
            let result = match adapter.mode {
                ReadMode::Lines => scan_lines(conn, adapter, &f, id, &policy, start, &mut stats),
                ReadMode::Whole => scan_whole(conn, adapter, &f, id, &policy, &mut stats),
            };
            summary.stats.add(&stats);
            match result {
                Ok(offset) => {
                    if adapter.mode == ReadMode::Lines {
                        save_state(conn, adapter.id, &f, offset, Some(f.stamp), None)?;
                    }
                    if stats.assistant_fragments > 0 || stats.messages_new > 0 {
                        summary.files_with_new_data += 1;
                    } else {
                        summary.files_unchanged += 1;
                    }
                }
                Err(e) => {
                    summary.files_failed += 1;
                    let message = e.to_string();
                    // 保留原本的進度，只記錄錯誤；stamp 清空讓下次重試
                    save_state(conn, adapter.id, &f, state.map_or(0, |s| s.offset), None, Some(&message))?;
                    summary.errors.push(ScanError { file: f.path.to_string_lossy().into_owned(), message });
                }
            }
            progress(done, summary.files_total, summary.stats.messages_new);
        }
    }
    crate::category::reclassify(conn, (!full).then_some(&summary.stats.sessions))?;
    summary.duration_ms = started.elapsed().as_millis() as u64;
    Ok(summary)
}
