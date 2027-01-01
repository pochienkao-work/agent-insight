-- Web 端資料表。由 app.migrate 在目標 schema（預設 web）內執行，檔案內不寫 schema 前綴。
-- 只建立 Web 自己的資料；不更動 public 內 AgentMonitor 的資料表。

-- Web 使用者（FR-01、FR-04）。account 不分大小寫唯一。
CREATE TABLE app_user (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account       text        NOT NULL CHECK (account = btrim(account) AND length(account) BETWEEN 1 AND 64),
  display_name  text        NOT NULL DEFAULT '',
  password_hash text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('admin', 'user')),
  is_active     boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_account_key ON app_user (lower(account));

-- Web User 對應的（電腦名稱, 電腦帳號）（FR-03、FR-05）。
-- 一個 Web User 可有多組；一組（電腦, 帳號）全域只屬於一個 Web User。
-- Windows 的電腦名稱與帳號不分大小寫，故以 lower() 判定唯一。
CREATE TABLE user_machine (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint      NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  hostname   text        NOT NULL CHECK (hostname = btrim(hostname) AND length(hostname) BETWEEN 1 AND 255),
  os_user    text        NOT NULL CHECK (os_user = btrim(os_user) AND length(os_user) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_machine_identity_key ON user_machine (lower(hostname), lower(os_user));
CREATE INDEX user_machine_user_idx ON user_machine (user_id);
