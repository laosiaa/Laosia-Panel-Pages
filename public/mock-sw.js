/*
 * Laosia-Panel · Cloudflare Pages 静态演示版的“后端”。
 *
 * Cloudflare Pages 只能托管静态文件，跑不了 Go + SQLite 服务端，所以这里用一个
 * Service Worker 在浏览器里模拟 `/api/*`，让页面拿到与真实后端完全一致的数据结构。
 *
 *  - 数据基线：/data/demo.json（由 seed 数据库导出：9 个分组、115 个图标、79 个文件）
 *  - 读写状态：IndexedDB（demo-sw 库 kv 表），刷新 / 换标签页都保留，清站点数据即恢复初始
 *  - 覆盖端点：登录、用户信息、面板配置、分组与图标的增删改排序、图标上传、文件列表等
 *  - 未实现的端点（更新检查、备份导入导出、在线图标搜索等）返回结构化空响应，不报错
 *
 * 真实部署若需要真后端，请改用 VPS / Docker 版（见仓库 README）。
 */

const DB_NAME = 'laosia-demo-sw'
const STORE = 'kv'
const STATE_KEY = 'state'
const CACHE_VERSION = 'laosia-demo-v1'

let memoryState = null
let loading = null

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE))
        db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idbGet() {
  try {
    const db = await openDB()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(STATE_KEY)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  catch {
    return null
  }
}

let persistTimer = null
function persist() {
  if (persistTimer)
    clearTimeout(persistTimer)
  persistTimer = setTimeout(async () => {
    try {
      const db = await openDB()
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(JSON.parse(JSON.stringify(memoryState)), STATE_KEY)
    }
    catch {}
  }, 120)
}

async function getState() {
  if (memoryState)
    return memoryState
  if (!loading) {
    loading = (async () => {
      const stored = await idbGet()
      if (stored && stored.groups)
        return (memoryState = stored)
      const res = await fetch(`/data/demo.json?v=${CACHE_VERSION}`, { cache: 'no-store' })
      const base = await res.json()
      base.uploads = base.uploads || {}
      base.seq = base.seq || 1000
      base.tokens = []
      memoryState = base
      return base
    })()
  }
  return loading
}

const nowISO = () => new Date().toISOString().replace('Z', '+08:00')
const nextId = (s) => ++s.seq

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
const ok = (data = {}) => json({ code: 0, data, msg: 'OK' })
const fail = (msg, code = -1) => json({ code, msg })
const paged = (list) => ({ count: 0, list })

function sortBy(list, key) {
  return [...list].sort((a, b) => (a[key] ?? 0) - (b[key] ?? 0) || (a.id ?? 0) - (b.id ?? 0))
}

function userView(s) {
  return {
    headImage: s.user.headImage || '',
    id: s.user.id,
    name: s.user.name,
    role: s.user.role,
    userId: s.user.id,
    username: s.user.username,
    mail: s.user.mail,
  }
}

function groupsWithItems(s, groupType) {
  const groups = sortBy(s.groups.filter(g => !groupType || g.groupType === groupType), 'sort')
  return groups.map(g => ({
    ...g,
    items: sortBy(s.items.filter(i => i.itemIconGroupId === g.id && (!groupType || g.groupType === groupType)), 'sort'),
  }))
}

/* ---------------- 上传：把 data URL 存进 IndexedDB 的状态里 ---------------- */
async function toDataURL(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk)
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk))
  // eslint-disable-next-line no-undef
  const b64 = btoa(bin)
  return `data:${blob.type || 'image/png'};base64,${b64}`
}

async function handleUpload(request) {
  const s = await getState()
  let file = null
  try {
    const fd = await request.formData()
    file = fd.get('imgfile')
  }
  catch {}
  if (!file || typeof file === 'string')
    return fail('未收到图片文件')
  if (file.size > 1_200_000)
    return fail('演示版单张图片上限 1.2MB（真实后端无此限制）')
  const dataUrl = await toDataURL(file)
  const id = `up${nextId(s)}`
  s.uploads[id] = dataUrl
  const src = `/__demo_upload/${id}`
  s.files.unshift({
    id: nextId(s),
    src,
    path: src.replace(/^\//, ''),
    fileName: file.name || `${id}.png`,
    fileType: new URL(request.url).searchParams.get('fileType') || 'icon',
    method: 'local',
    ext: (file.name || '').split('.').pop() || 'png',
    createTime: nowISO(),
    updateTime: nowISO(),
    inUse: false,
    refCount: 0,
    refs: [],
  })
  persist()
  return ok({ imageUrl: src, src, url: src })
}

/* ---------------- 端路由 ---------------- */
async function handleApi(request, url) {
  const s = await getState()
  const path = url.pathname.replace(/^\/api/, '')
  const method = request.method.toUpperCase()
  let body = {}
  if (method === 'POST' || method === 'PUT') {
    try {
      body = await request.clone().json()
    }
    catch {
      body = {}
    }
  }

  // ---- 上传 ----
  if (path.startsWith('/file/uploadImg'))
    return handleUpload(request)

  // ---- 开放接口（GET） ----
  if (path === '/openness/loginConfig')
    return ok(s.loginConfig)
  if (path === '/openness/getDisclaimer' || path === '/openness/getAboutDescription')
    return ok('')

  // ---- 登录 / 登出 ----
  if (path === '/login') {
    const username = (body.username || '').trim()
    const password = (body.password || '').trim()
    if (!username || !password)
      return fail('请输入账号和密码', 1004)
    const token = `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    s.tokens.push(token)
    persist()
    return ok({ ...userView(s), token, status: 1, role: 1, referralCode: '' })
  }
  if (path === '/logout')
    return ok({})
  if (path === '/user/getInfo')
    return ok(userView(s))
  if (path === '/user/getAuthInfo')
    return ok({ ...userView(s), menuList: [], buttonList: [] })
  if (path === '/user/updateInfo') {
    if (body.name)
      s.user.name = body.name
    if (body.headImage !== undefined)
      s.user.headImage = body.headImage
    persist()
    return ok(userView(s))
  }
  if (path === '/user/updatePassword')
    return ok({})
  if (path === '/user/getReferralCode')
    return ok('DEMO')

  // ---- 关于 / 更新 ----
  if (path === '/about')
    return ok(s.about)
  if (path === '/system/update/check') {
    return ok({
      currentVersion: '1.0.2',
      latestVersion: '1.0.2',
      hasUpdate: false,
      canSelfUpdate: false,
      runtimeEnv: 'cloudflare-pages',
      releaseUrl: 'https://github.com/laosiaa/Laosia-Panel/releases',
      releaseNotes: 'Cloudflare Pages 静态演示版：检查更新由后端完成，此处不可用。',
      publishedAt: nowISO(),
      assetName: '',
      assetSize: 0,
    })
  }
  if (path === '/system/update/apply')
    return fail('静态演示版不支持在线更新')

  // ---- 公告 ----
  if (path === '/notice/getListByDisplayType')
    return ok(paged([]))

  // ---- 面板配置 ----
  if (path === '/panel/userConfig/get')
    return ok(s.userConfig)
  if (path === '/panel/userConfig/set') {
    if (body.panel || body.searchEngine) {
      s.userConfig = {
        userId: s.userConfig.userId || 1,
        panel: { ...(s.userConfig.panel || {}), ...(body.panel || {}) },
        searchEngine: { ...(s.userConfig.searchEngine || {}), ...(body.searchEngine || {}) },
      }
      persist()
    }
    return ok(s.userConfig)
  }

  // ---- 分组 ----
  if (path === '/panel/itemIconGroup/getList') {
    const list = sortBy(s.groups.filter(g => !body.groupType || g.groupType === body.groupType), 'sort')
    return ok(paged(list))
  }
  if (path === '/panel/itemIconGroup/edit') {
    const src = body
    if (src.id) {
      const g = s.groups.find(x => x.id === src.id)
      if (g)
        Object.assign(g, sanitizeGroup(src), { updateTime: nowISO() })
    }
    else {
      const g = {
        id: nextId(s),
        createTime: nowISO(),
        updateTime: nowISO(),
        sort: src.sort ?? s.groups.length + 1,
        title: src.title || '新分组',
        icon: src.icon || 'lucide:folder',
        description: src.description || '',
        groupType: src.groupType || 'website',
        isPrivate: src.isPrivate ?? false,
        userId: s.user.id,
        ...sanitizeGroup(src),
      }
      s.groups.push(g)
      persist()
      return ok(g)
    }
    persist()
    return ok(body)
  }
  if (path === '/panel/itemIconGroup/deletes') {
    const ids = body.ids || []
    s.groups = s.groups.filter(g => !ids.includes(g.id))
    s.items = s.items.filter(i => !ids.includes(i.itemIconGroupId))
    persist()
    return ok({})
  }
  if (path === '/panel/itemIconGroup/saveSort') {
    for (const it of body.sortItems || []) {
      const g = s.groups.find(x => x.id === (it.id ?? it.ID))
      if (g)
        g.sort = it.sort
    }
    persist()
    return ok({})
  }

  // ---- 图标 ----
  if (path === '/panel/itemIcon/getListWithGroups')
    return ok(paged(groupsWithItems(s, body.groupType || undefined)))
  if (path === '/panel/itemIcon/getListByGroupId') {
    const list = sortBy(s.items.filter(i => !body.itemIconGroupId || i.itemIconGroupId === body.itemIconGroupId), 'sort')
    return ok(paged(list))
  }
  if (path === '/panel/itemIcon/edit') {
    const src = body
    if (src.id) {
      const it = s.items.find(x => x.id === src.id)
      if (it)
        Object.assign(it, sanitizeItem(src), { updateTime: nowISO() })
    }
    else {
      const it = {
        id: nextId(s),
        createTime: nowISO(),
        updateTime: nowISO(),
        sort: s.items.filter(i => i.itemIconGroupId === src.itemIconGroupId).length + 1,
        userId: s.user.id,
        ...sanitizeItem(src),
      }
      s.items.push(it)
      persist()
      return ok(it)
    }
    persist()
    return ok(body)
  }
  if (path === '/panel/itemIcon/addMultiple') {
    const list = Array.isArray(body) ? body : (body.items || [])
    for (const src of list) {
      s.items.push({
        id: nextId(s),
        createTime: nowISO(),
        updateTime: nowISO(),
        sort: s.items.filter(i => i.itemIconGroupId === src.itemIconGroupId).length + 1,
        userId: s.user.id,
        ...sanitizeItem(src),
      })
    }
    persist()
    return ok({ count: list.length })
  }
  if (path === '/panel/itemIcon/deletes') {
    const ids = body.ids || []
    s.items = s.items.filter(i => !ids.includes(i.id))
    persist()
    return ok({})
  }
  if (path === '/panel/itemIcon/saveSort') {
    const gid = body.itemIconGroupId
    for (const it of body.sortItems || []) {
      const item = s.items.find(x => x.id === (it.id ?? it.ID))
      if (item) {
        item.sort = it.sort
        if (gid)
          item.itemIconGroupId = gid
      }
    }
    persist()
    return ok({})
  }
  if (path === '/panel/itemIcon/saveSortBatch') {
    for (const g of body.groups || []) {
      const gid = g.itemIconGroupId
      for (const it of g.sortItems || []) {
        const item = s.items.find(x => x.id === (it.id ?? it.ID))
        if (item) {
          item.sort = it.sort
          if (gid)
            item.itemIconGroupId = gid
        }
      }
    }
    persist()
    return ok({})
  }
  if (path === '/panel/itemIcon/importOverwrite' || path === '/panel/itemIcon/importAppend') {
    const groups = body.groups || []
    let items = 0
    for (const g of groups) {
      let gid
      if (path.endsWith('Overwrite')) {
        const old = s.groups.find(x => x.title === g.title)
        if (old) {
          gid = old.id
          s.items = s.items.filter(i => i.itemIconGroupId !== gid)
          Object.assign(old, sanitizeGroup(g))
        }
      }
      if (!gid) {
        gid = nextId(s)
        s.groups.push({
          id: gid,
          createTime: nowISO(),
          updateTime: nowISO(),
          sort: s.groups.length + 1,
          userId: s.user.id,
          ...sanitizeGroup(g),
        })
      }
      for (const it of g.items || []) {
        s.items.push({
          id: nextId(s),
          createTime: nowISO(),
          updateTime: nowISO(),
          sort: (it.sort ?? items + 1),
          itemIconGroupId: gid,
          userId: s.user.id,
          ...sanitizeItem(it),
        })
        items++
      }
    }
    persist()
    return ok({ groups: groups.length, items, skippedItems: 0 })
  }

  // ---- 文件（图标 / 壁纸库） ----
  if (path === '/file/getList') {
    const type = body.fileType
    const list = (s.files || []).filter(f => !type || f.fileType === type)
    return ok(paged(list))
  }
  if (path === '/file/deletes') {
    const ids = body.ids || []
    s.files = (s.files || []).filter(f => !ids.includes(f.id))
    persist()
    return ok({})
  }

  // ---- 用户管理 ----
  if (path === '/panel/users/getList')
    return ok(paged([userView(s)]))
  if (path === '/panel/users/getPublicVisitUser')
    return ok({ ...s.user, password: '', token: '' })
  if (path === '/panel/users/setPublicVisitUser')
    return ok({})
  if (path === '/panel/users/create' || path === '/panel/users/update')
    return ok(userView(s))
  if (path === '/panel/users/deletes')
    return fail('演示版不能删除账号')

  // ---- 系统设置 / 角色 ----
  if (path === '/admin/systemSetting/getApplicationSetting')
    return ok({ appName: 'Laosia-Panel', version: '1.0.2', runtimeEnv: 'cloudflare-pages', demo: true })
  if (path === '/admin/systemSetting/getEmail')
    return ok({ host: '', port: 465, userName: '', password: '', from: '' })
  if (path === '/admin/roleManage/getSystemList')
    return ok(paged([]))
  if (path === '/admin/roleManage/getInfo')
    return ok({ menus: [], buttons: [] })
  if (path === '/system/moduleConfig/getByName' || path === '/system/moduleConfig/save')
    return ok({})

  // ---- 备份 ----
  if (path === '/panel/backup/export')
    return fail('静态演示版不支持导出备份')

  // ---- 兜底：所有未实现的端点都给结构化空响应，页面不报错 ----
  return ok({})
}

function sanitizeGroup(g) {
  const out = {}
  for (const k of ['title', 'icon', 'description', 'groupType', 'isPrivate', 'sort', 'backgroundColor'])
    if (g[k] !== undefined)
      out[k] = g[k]
  return out
}

function sanitizeItem(i) {
  const out = {}
  for (const k of ['icon', 'title', 'url', 'urlTitle', 'lanUrl', 'extraLinks', 'description', 'note', 'openMethod', 'sort', 'pinned', 'itemIconGroupId', 'backgroundColor', 'fontIcon', 'itemType'])
    if (i[k] !== undefined)
      out[k] = i[k]
  return out
}

/* ---------------- 安装 / 激活 ---------------- */
self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(caches.open(CACHE_VERSION).then(c => c.addAll(['/data/demo.json'])).catch(() => {}))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin)
    return

  // 演示版上传的图片
  if (url.pathname.startsWith('/__demo_upload/')) {
    event.respondWith((async () => {
      const s = await getState()
      const dataUrl = s.uploads[url.pathname.split('/').pop()]
      if (!dataUrl)
        return new Response('not found', { status: 404 })
      const [head, b64] = dataUrl.split(',')
      const type = /data:([^;]+)/.exec(head)?.[1] || 'image/png'
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++)
        bytes[i] = bin.charCodeAt(i)
      return new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } })
    })())
    return
  }

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(handleApi(event.request, url).catch(err => fail(`演示版接口异常：${err && err.message ? err.message : err}`)))
  }
})
