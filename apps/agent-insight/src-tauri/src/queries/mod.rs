//! 畫面查詢（口徑沿用 AgentMonitor queries/*.ts）。本機資料庫只有本人的資料。
pub mod sessions;
pub mod stats;

use chrono::{Local, NaiveTime, TimeZone, Utc};
use rusqlite::{types::ValueRef, Connection, Params};
use serde_json::{Map, Value};

/// [from, to)；today 為本機時區 0 點起，7d／30d 含今日
pub fn resolve_range(key: &str) -> (String, String) {
    let now = Utc::now();
    let to = crate::db::iso(now + chrono::Duration::milliseconds(1));
    let back = match key {
        "today" => 0,
        "7d" => 6,
        "30d" => 29,
        _ => return ("1970-01-01T00:00:00.000Z".into(), to),
    };
    let day = Local::now().date_naive() - chrono::Duration::days(back);
    let from = Local
        .from_local_datetime(&day.and_time(NaiveTime::MIN))
        .earliest()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|| Utc.from_utc_datetime(&day.and_time(NaiveTime::MIN)));
    (crate::db::iso(from), to)
}

/// 查詢結果轉成 JSON 物件（欄位名稱即 SQL 別名）
pub fn rows<P: Params>(conn: &Connection, sql: &str, params: P) -> anyhow::Result<Vec<Map<String, Value>>> {
    let mut stmt = conn.prepare(sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let out = stmt
        .query_map(params, |r| {
            let mut m = Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match r.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(x) => x.into(),
                    ValueRef::Real(x) => x.into(),
                    ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                    ValueRef::Blob(_) => Value::Null,
                };
                m.insert(name.clone(), v);
            }
            Ok(m)
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(out)
}
