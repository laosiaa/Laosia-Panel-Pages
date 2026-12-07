# Laosia-Panel · Cloudflare Pages 版（D1 + KV 真后端）

[Laosia-Panel](https://github.com/laosiaa/Laosia-Panel) 的 **Serverless 发行版**：前端构建产物 + Cloudflare Pages Functions 提供的 `/api/*`，结构化数据存 **D1**（SQLite），图片与会话存 **KV**。不需要服务器、不需要 Docker，推上去就能用，全球任意设备看到的是同一份数据。

**在线演示：<https://laosia-panel.pages.dev>**

> 上级项目 [Laosia-Panel](https://github.com/laosiaa/Laosia-Panel) 是 Go + SQLite 的完整服务端（Docker 部署）。本仓库用 Pages Functions 重写了它的 HTTP 接口层，前端构建产物一行未改。

## 架构

| 层 | 位置 | 存什么 |
| --- | --- | --- |
| 静态资源 | Pages Assets（`public/`） | 前端构建产物、示例图片、`data/demo.json` 播种基线 |
| 接口 | Pages Functions（`functions/api/[[path]].js`） | 全部 `/api/*`，约 45 个端点 |
| 结构化数据 | D1 `laosia-panel-db` | `icon_group` / `icon_item` / `files` / `meta` 四张表 |
| 图片 + 会话 | KV `laosia-panel-data` | `blob:<id>` 上传图片、`token:<t>` 登录令牌（7 天）、`snapshot` 读缓存（300 秒） |

- **首次访问自动建表**：D1 为空时用 `public/data/demo.json`（9 分组 / 115 图标 / 79 文件，真实面板导出）播种，fork 后无需手工迁移。
- **读接口公开、写接口鉴权**：面板可以匿名浏览；增删改、上传、保存配置必须带 `token` 头或 `Authorization: Bearer <token>`。
- **快照缓存**：整表读取结果放进 KV 缓存 300 秒，任何写入立即失效，兼顾 D1 免费额度与响应速度。

## 部署

### 1. 准备两个 Cloudflare 资源

```bash
npx wrangler kv namespace create laosia-panel-data      # 记下返回的 id
npx wrangler d1 create laosia-panel-db                  # 记下 database_id
```

把这两个 id 填进 `wrangler.toml` 的 `[[kv_namespaces]]` 与 `[[d1_databases]]`。

### 2. 设置管理员密码

```bash
npx wrangler pages secret put PANEL_PASSWORD --project-name <你的项目名>
```

不设置时回退到演示密码 `laosia-demo`，**公开站点务必改掉**。

### 3. 发布

```bash
npx wrangler pages deploy public --project-name <你的项目名>
```

也可以在 Cloudflare 控制台 Connect to Git（Build command 留空、Build output directory 填 `public`），或使用本仓库的 GitHub Actions 模板 `.github/workflows/deploy-pages.yml`——在仓库 Secrets 里填 `CLOUDFLARE_API_TOKEN`（需 Pages:Edit）和 `CLOUDFLARE_ACCOUNT_ID`，push 即自动发布。

## 本地开发

```bash
npx wrangler pages dev public --port 8788 --binding PANEL_PASSWORD=你的密码
```

本地 D1 / KV 是模拟的，数据落在 `.wrangler/state/`，首次请求同样会自动建表播种。

## 目录结构

```
functions/api/[[path]].js   # 唯一后端：路由、鉴权、D1 读写、KV 存储
public/
├── index.html              # 应用入口（会注销旧版遗留的 Service Worker）
├── data/demo.json          # 播种基线（9 分组 / 115 图标 / 79 文件）
├── assets/                 # 前端构建产物（JS/CSS/字体）
├── uploads/                # 示例图标与壁纸
├── custom/                 # 自定义 CSS/JS 挂载点（留空占位）
└── favicon* / logo.png     # 站点图标
```

## 数据表

```sql
CREATE TABLE meta       (key TEXT PRIMARY KEY, value TEXT NOT NULL);          -- user / userConfig / loginConfig / about / seq
CREATE TABLE icon_group (id INTEGER PRIMARY KEY, sort INTEGER, data TEXT);    -- 分组
CREATE TABLE icon_item  (id INTEGER PRIMARY KEY, group_id INTEGER, sort INTEGER, data TEXT); -- 站点图标
CREATE TABLE files      (id INTEGER PRIMARY KEY, file_type TEXT, data TEXT);  -- 上传记录
```

`data` 列存整行 JSON，便于与前端字段保持一一对应；排序列 `sort` / `group_id` 独立成列用于排序。

## 功能对照

| 功能 | Pages 版 | 说明 |
| --- | --- | --- |
| 浏览面板、分组、深浅色、壁纸 | ✅ | 与原版一致 |
| 登录 / 退出 | ✅ | 密码 = `PANEL_PASSWORD`，令牌存 KV |
| 增删改图标、分组、拖动排序 | ✅ | 写 D1，多端共享 |
| 上传图标 / 壁纸 | ✅ | 存 KV（`/api/blob/<id>` 直出），单张 ≤ 2MB |
| 多端同步 | ✅ | 换设备登录看到同一份数据 |
| 在线图标搜索（igoutu / iconify / 站点抓取） | ❌ | 需要外网代理与第三方接口，返回空结果 |
| 备份导入 / 导出 | ❌ | 需要服务端文件系统；可用 `wrangler d1 export` 导出 |
| 检查更新 / 在线升级 | ❌ | 需要拉取 GitHub Release 并替换文件 |
| 多用户 / 角色权限 | ❌ | 单管理员模型 |

需要上面这些能力时，请部署完整版：[Laosia-Panel](https://github.com/laosiaa/Laosia-Panel)（Docker 一条命令）。

## 许可

MIT，见 [LICENSE](./LICENSE)。界面与前端资源来自 [Laosia-Panel](https://github.com/laosiaa/Laosia-Panel)（fork 自 AnGe-Panel v2.27，上游为 [Sun-Panel](https://github.com/hslr-s/sun-panel)），保留原作者署名。
