# Laosia-Panel · Cloudflare Pages 版

[Laosia-Panel](https://github.com/laosiaa/Laosia-Panel) 的**纯静态**发行版，专为 Cloudflare Pages（Workers 静态资源）打造：不需要服务器、不需要数据库、不需要 Docker，推上去就能用。

**在线演示：<https://laosia-panel.pages.dev>**（账号密码随便填，改动只存在你自己的浏览器里）

> 上级项目 [Laosia-Panel](https://github.com/laosiaa/Laosia-Panel) 是 Go + SQLite 的完整服务端（Docker 部署）。本仓库不包含 Go 后端，页面数据由浏览器端 Service Worker 模拟，用于**演示、体验和前端二次开发**。

## 特点

- **零后端**：Cloudflare Pages 免费额度即可托管，全球 CDN 加速。
- **真实数据**：内置 9 个分组、115 个站点图标、79 张图片（从真实面板导出），打开即是成品面板。
- **可交互**：登录、增删改图标与分组、拖动排序、上传图标/壁纸、改主题壁纸——改动保存在浏览器 IndexedDB 里，刷新不丢，清站点数据即还原。
- **同款界面**：直接使用 Laosia-Panel 1.0.2 的前端构建产物，样式、动画、快捷键与原版一致。

## 一键部署

### 方式一：Cloudflare 控制台（推荐，全图形化）

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选择本仓库，构建设置留空：
   - Framework preset：`None`
   - Build command：（留空）
   - Build output directory：`public`
3. **Save and Deploy**，约 30 秒后拿到 `https://<project>.pages.dev`。
4. 想绑自定义域名：项目 → **Custom domains** → 添加，按提示加 CNAME。

### 方式二：命令行（wrangler）

```bash
git clone https://github.com/laosiaa/Laosia-Panel-Pages.git
cd Laosia-Panel-Pages
npx wrangler pages deploy public --project-name laosia-panel
```

首次会要求浏览器授权登录 Cloudflare。也可以 `export CLOUDFLARE_API_TOKEN=...`（需要 `Cloudflare Pages:Edit` 权限）后用 CI 部署，本仓库已带 GitHub Actions 模板（`.github/workflows/deploy-pages.yml`），在仓库 Secrets 里填 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` 即可自动发布。

## 本地预览

必须用 HTTP 服务打开，直接双击 `index.html` 不行（Service Worker 需要 http/https）：

```bash
npx serve public
# 或
python -m http.server 8080 --directory public
```

## 演示账号

账号、密码随便填（非空即可）→ 进入管理员视图，可以体验完整的增删改。数据存在你自己的浏览器里，不会上传到任何服务器。

## 目录结构

```
public/
├── index.html            # 应用入口（已挂载 mock-sw.js）
├── mock-sw.js            # 浏览器端“后端”：拦截 /api/*，模拟登录、增删改、上传
├── data/demo.json        # 演示数据基线（9 分组 / 115 图标 / 79 文件）
├── assets/               # 前端构建产物（JS/CSS/字体）
├── uploads/              # 示例图标与壁纸
├── custom/               # 自定义 CSS/JS 挂载点（留空占位）
└── favicon* / logo.png   # 站点图标
```

## 哪些功能能用、哪些不能用

| 功能 | Pages 版 | 说明 |
| --- | --- | --- |
| 浏览面板、分组、深浅色、壁纸 | ✅ | 与原版一致 |
| 登录 / 退出 | ✅ | 任意账号，演示用 |
| 增删改图标、分组、拖动排序 | ✅ | 存浏览器 IndexedDB |
| 上传图标 / 壁纸 | ✅ | 单张 ≤ 1.2MB，转 base64 存浏览器 |
| 在线图标搜索（igoutu / iconify / 站点图标抓取） | ❌ | 需要后端代理，返回空结果 |
| 备份导入 / 导出 | ❌ | 需要服务端文件系统 |
| 检查更新 / 在线升级 | ❌ | 需要后端版本接口 |
| 多用户、权限、密码校验 | ❌ | 无服务端，任何人登录都是管理员 |

需要上面这些能力时，请部署完整版：见 [Laosia-Panel](https://github.com/laosiaa/Laosia-Panel)（Docker 一条命令）。

## 想接真后端？

`mock-sw.js` 是唯一的数据层，约 500 行，路由集中在一个 `handleApi()` 里。要接 Cloudflare Workers + D1、或你自己的 API，把它删掉（或改成 `fetch` 透传到真实 API）即可，前端构建产物不需要改。

## 许可

MIT，见 [LICENSE](./LICENSE)。界面与前端资源来自 [Laosia-Panel](https://github.com/laosiaa/Laosia-Panel)（fork 自 AnGe-Panel v2.27，上游为 [Sun-Panel](https://github.com/hslr-s/sun-panel)），保留原作者署名。
