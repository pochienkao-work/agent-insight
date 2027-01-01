//! 這台電腦與目前登入者；取值方式須與 Node 的 os.userInfo()／os.hostname() 一致，兩個 App 的資料才會歸在一起。
#[derive(Clone, Debug, PartialEq)]
pub struct Identity {
    pub os_user: String,
    pub hostname: String,
}

pub fn current() -> Identity {
    let os_user = whoami::username();
    let hostname = gethostname::gethostname().to_string_lossy().into_owned();
    Identity {
        os_user: if os_user.is_empty() { "unknown".into() } else { os_user },
        hostname: if hostname.is_empty() { "unknown".into() } else { hostname },
    }
}
