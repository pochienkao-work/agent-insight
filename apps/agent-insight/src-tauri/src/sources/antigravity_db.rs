//! Antigravity 的 SQLite：gen_metadata（protobuf）與 conversation_summaries。
//! 欄位編號為依數值型態推測（1.19 模型、1.4.2 未快取輸入、1.4.3 輸出、1.4.5 快取讀取）；解析不出來一律留空。
//! 先複製到暫存目錄再開啟，不在 Antigravity 目錄產生或改動任何檔案。
use super::Usage;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::Path;

pub struct Generation {
    pub steps: Vec<i64>,
    pub model: Option<String>,
    pub usage: Option<Usage>,
}

#[derive(Default, Clone)]
pub struct Summary {
    pub title: Option<String>,
    pub preview: Option<String>,
    pub parent: Option<String>,
    pub agent_name: Option<String>,
}

impl Summary {
    pub fn merge(&mut self, o: Summary) {
        self.title = self.title.take().or(o.title);
        self.preview = self.preview.take().or(o.preview);
        self.parent = self.parent.take().or(o.parent);
        self.agent_name = self.agent_name.take().or(o.agent_name);
    }
    pub fn display_title(&self) -> Option<String> {
        self.title.clone().or_else(|| self.preview.clone()).or_else(|| {
            self.parent.as_ref().map(|_| self.agent_name.as_ref().map_or("子 Agent".into(), |a| format!("子 Agent：{a}")))
        })
    }
}

enum Field<'a> {
    Int(u64),
    Bytes(&'a [u8]),
    Other,
}

fn varint(b: &[u8], pos: &mut usize) -> Option<u64> {
    let mut out = 0u64;
    for i in 0..10 {
        let c = *b.get(*pos)?;
        *pos += 1;
        out |= ((c & 0x7f) as u64) << (7 * i).min(63);
        if c & 0x80 == 0 {
            return Some(out);
        }
    }
    None
}

fn fields(b: &[u8]) -> Option<Vec<(u64, Field<'_>)>> {
    let mut pos = 0;
    let mut out = Vec::new();
    while pos < b.len() {
        let key = varint(b, &mut pos)?;
        let (no, wire) = (key >> 3, key & 7);
        if no == 0 {
            return None;
        }
        out.push((no, match wire {
            0 => Field::Int(varint(b, &mut pos)?),
            1 | 5 => {
                pos = pos.checked_add(if wire == 1 { 8 } else { 4 }).filter(|p| *p <= b.len())?;
                Field::Other
            }
            2 => {
                let len = usize::try_from(varint(b, &mut pos)?).ok()?;
                let end = pos.checked_add(len).filter(|p| *p <= b.len())?;
                let slice = &b[pos..end];
                pos = end;
                Field::Bytes(slice)
            }
            _ => return None,
        }));
    }
    Some(out)
}

fn bytes<'a>(f: &[(u64, Field<'a>)], no: u64) -> Option<&'a [u8]> {
    f.iter().find_map(|(n, v)| match v {
        Field::Bytes(b) if *n == no => Some(*b),
        _ => None,
    })
}

fn int(f: &[(u64, Field)], no: u64) -> Option<u64> {
    f.iter().find_map(|(n, v)| match v {
        Field::Int(i) if *n == no => Some(*i),
        _ => None,
    })
}

fn usage_of(u: &[(u64, Field)]) -> Option<Usage> {
    let (input, output) = (int(u, 2), int(u, 3));
    if input.is_none() && output.is_none() {
        return None;
    }
    let cache_read = int(u, 5).unwrap_or(0);
    // 已觀察到的不變式：輸出合計＝兩個細分欄位相加；不成立代表格式改版，不採用
    let parts = [int(u, 9), int(u, 10)];
    if parts.iter().any(Option::is_some) && parts.iter().map(|p| p.unwrap_or(0)).sum::<u64>() != output.unwrap_or(0) {
        return None;
    }
    let v = [input.unwrap_or(0), output.unwrap_or(0), cache_read];
    if v.iter().any(|x| *x > 1_000_000_000_000) || v.iter().all(|x| *x == 0) {
        return None;
    }
    Some(Usage { input: v[0] as i64, output: v[1] as i64, cache_creation: 0, cache_read: v[2] as i64 })
}

pub fn decode_generation(data: &[u8]) -> Option<Generation> {
    let top = fields(data)?;
    let packed = bytes(&top, 2)?;
    let inner = fields(bytes(&top, 1)?)?;
    let mut steps = Vec::new();
    let mut pos = 0;
    while pos < packed.len() {
        steps.push(varint(packed, &mut pos)? as i64);
    }
    let model = bytes(&inner, 19)
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|m| (1..=100).contains(&m.len()) && m.bytes().all(|c| (0x21..=0x7e).contains(&c)))
        .map(Into::into);
    let usage = match bytes(&inner, 4) {
        Some(u) => usage_of(&fields(u)?),
        None => None,
    };
    Some(Generation { steps, model, usage })
}

struct TempDir(std::path::PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn with_copy<T>(db: &Path, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> anyhow::Result<T> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = TempDir(std::env::temp_dir().join(format!("agentinsight-ag-{}-{n}", std::process::id())));
    std::fs::create_dir_all(&dir.0)?;
    let copy = dir.0.join("c.db");
    std::fs::copy(db, &copy)?;
    let mut wal = db.as_os_str().to_os_string();
    wal.push("-wal");
    if Path::new(&wal).exists() {
        std::fs::copy(&wal, dir.0.join("c.db-wal"))?;
    }
    let conn = Connection::open(&copy)?;
    Ok(f(&conn)?)
}

/// Err(true)＝暫時性失敗（下次重讀）；Err(false)＝格式不符
pub fn read_generations(db: &Path) -> Result<Vec<Generation>, bool> {
    with_copy(db, |c| {
        let mut stmt = c.prepare("SELECT data FROM gen_metadata ORDER BY idx")?;
        let rows = stmt.query_map([], |r| r.get::<_, Option<Vec<u8>>>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().flatten().filter_map(|d| decode_generation(&d)).collect())
    })
    .map_err(|e| {
        let m = e.to_string();
        !(m.contains("no such table") || m.contains("no such column"))
    })
}

fn first_line(v: Option<String>) -> Option<String> {
    v.and_then(|t| t.trim().lines().next().map(|l| l.trim().to_string())).filter(|t| !t.is_empty())
}

pub fn read_summaries(path: &Path) -> HashMap<String, Summary> {
    if !path.exists() {
        return HashMap::new();
    }
    with_copy(path, |c| {
        // SELECT *：不同版本可能缺少部分欄位
        let mut stmt = c.prepare("SELECT * FROM conversation_summaries")?;
        let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt
            .query_map([], |r| {
                let get = |col: &str| names.iter().position(|n| n == col).and_then(|i| r.get::<_, Option<String>>(i).ok().flatten());
                let id = get("conversation_id").unwrap_or_default();
                let parent = get("parent_conversation_id").filter(|p| !p.is_empty() && *p != id);
                Ok((id, Summary { title: first_line(get("title")), preview: first_line(get("preview")), parent, agent_name: first_line(get("agent_name")) }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().filter(|(id, _)| !id.is_empty()).collect())
    })
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(no: u8, body: &[u8]) -> Vec<u8> {
        [&[(no << 3) | 2, body.len() as u8], body].concat()
    }

    #[test]
    fn decodes_generation() {
        let usage = [0x10, 100, 0x18, 7, 0x28, 3, 0x48, 4, 0x50, 3];
        let inner = [field(4, &usage), vec![0x9a, 0x01, 1, b'm']].concat();
        let data = [field(1, &inner), field(2, &[5, 6])].concat();
        let g = decode_generation(&data).unwrap();
        assert_eq!((g.steps, g.model.as_deref()), (vec![5, 6], Some("m")));
        assert_eq!(g.usage.unwrap(), Usage { input: 100, output: 7, cache_creation: 0, cache_read: 3 });
        assert!(decode_generation(&[0xff, 0xff]).is_none());
    }
}
