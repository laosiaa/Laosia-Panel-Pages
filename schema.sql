-- Laosia-Panel · Cloudflare Pages 版 D1 结构
-- 首次访问时由 functions/api/[[path]].js 的 bootstrap() 自动执行，也可手工导入：
--   npx wrangler d1 execute laosia-panel-db --remote --file schema.sql

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS icon_group (
  id   INTEGER PRIMARY KEY,
  sort INTEGER NOT NULL DEFAULT 0,
  data TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS icon_item (
  id       INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL DEFAULT 0,
  sort     INTEGER NOT NULL DEFAULT 0,
  data     TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id        INTEGER PRIMARY KEY,
  file_type TEXT,
  data      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_icon_group_sort ON icon_group (sort);
CREATE INDEX IF NOT EXISTS idx_icon_item_group  ON icon_item (group_id, sort);
