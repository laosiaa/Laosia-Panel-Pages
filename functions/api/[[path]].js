/*
 * Laosia-Panel · Cloudflare Pages 版后端（Pages Functions · D1 + KV）
 *
 * 分层：
 *   D1  laosia-panel-db   → 结构化数据：meta / icon_group / icon_item / files
 *   KV  laosia-panel-data → 图片 blob（blob:<id>）、登录令牌（token:<t>, TTL 7d）、
 *                           读快照缓存（snapshot, TTL 300s，任何写入即失效）
 *
 * 读接口开放；写接口要求 token 头或 Authorization: Bearer <token>；
 * 管理密码来自环境变量 PANEL_PASSWORD。
 */

const TOKEN_TTL = 60 * 60 * 24 * 7
const SNAP_TTL = 300
const SNAP_KEY = 'snapshot'

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
const ok = (data = {}) => json({ code: 0, data, msg: 'OK' })
const fail = (msg, code = -1) => json({ code, msg })
const nowISO = () => new Date().toISOString()

const nextId = (s) => (s.seq = Math.max(s.seq || 1000, 1000) + 1)
const sortBy = (list, key) =>
  [...list].sort((a, b) => (a[key] ?? 0) - (b[key] ?? 0) || (a.id ?? 0) - (b.id ?? 0))

const pick = (o, keys) => {
  const out = {}
  for (const k of keys) {
    if (o[k] !== undefined)
      out[k] = o[k]
  }
  return out
}
const FIELD_GROUP = ['title', 'icon', 'description', 'groupType', 'isPrivate', 'sort', 'backgroundColor']
const FIELD_ITEM = ['icon', 'title', 'url', 'urlTitle', 'lanUrl', 'extraLinks', 'description', 'note', 'openMethod', 'sort', 'pinned', 'itemIconGroupId', 'backgroundColor', 'fontIcon', 'itemType']

/* ---------------- 读取：D1 为真源，KV 做快照缓存 ---------------- */

const DDL = `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS icon_group (id INTEGER PRIMARY KEY, sort INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS icon_item (id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, file_type TEXT, data TEXT NOT NULL);`

/* 首次访问自动建表 + 用静态基线 data/demo.json 播种（fork 后无需手工迁移） */
async function bootstrap(env, origin) {
  if (await env.PANEL_KV.get('bootstrapped'))
    return
  await env.PANEL_DB.exec(DDL)

  const row = await env.PANEL_DB.prepare('SELECT COUNT(*) AS n FROM icon_group').first('n')
  if (!row) {
    const res = await env.ASSETS.fetch(new Request(new URL('/data/demo.json', origin).toString()))
    const base = await res.json()
    const stmts = []
    for (const k of ['user', 'loginConfig', 'userConfig', 'about'])
      stmts.push(env.PANEL_DB.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(k, JSON.stringify(base[k] || {})))
    for (const g of base.groups || [])
      stmts.push(env.PANEL_DB.prepare('INSERT INTO icon_group(id, sort, data) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET sort = excluded.sort, data = excluded.data')
        .bind(g.id, g.sort ?? 0, JSON.stringify(g)))
    for (const it of base.items || [])
      stmts.push(env.PANEL_DB.prepare('INSERT INTO icon_item(id, group_id, sort, data) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, sort = excluded.sort, data = excluded.data')
        .bind(it.id, it.itemIconGroupId ?? 0, it.sort ?? 0, JSON.stringify(it)))
    for (const f of base.files || [])
      stmts.push(env.PANEL_DB.prepare('INSERT INTO files(id, file_type, data) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET file_type = excluded.file_type, data = excluded.data')
        .bind(f.id, f.fileType || 'icon', JSON.stringify(f)))
    const seq = Math.max(1000, ...(base.groups || []).map(g => g.id || 0), ...(base.items || []).map(i => i.id || 0), ...(base.files || []).map(f => f.id || 0))
    stmts.push(env.PANEL_DB.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind('seq', JSON.stringify(seq)))
    for (let i = 0; i < stmts.length; i += 40)
      await env.PANEL_DB.batch(stmts.slice(i, i + 40))
  }
  await env.PANEL_KV.put('bootstrapped', '1')
}

async function loadState(env, origin) {
  const cached = await env.PANEL_KV.get(SNAP_KEY)
  if (cached) {
    try {
      const parsed = JSON.parse(cached)
      if (parsed && parsed.groups)
        return parsed
    }
    catch {}
  }

  const [meta, groups, items, files] = await env.PANEL_DB.batch([
    env.PANEL_DB.prepare('SELECT key, value FROM meta'),
    env.PANEL_DB.prepare('SELECT data FROM icon_group ORDER BY sort, id'),
    env.PANEL_DB.prepare('SELECT data FROM icon_item ORDER BY group_id, sort, id'),
    env.PANEL_DB.prepare('SELECT data FROM files ORDER BY id DESC'),
  ])

  const state = { user: {}, loginConfig: {}, userConfig: {}, about: {}, groups: [], items: [], files: [], seq: 1000 }
  for (const row of meta.results || []) {
    try {
      state[row.key] = JSON.parse(row.value)
    }
    catch {}
  }
  state.groups = (groups.results || []).map(r => JSON.parse(r.data))
  state.items = (items.results || []).map(r => JSON.parse(r.data))
  state.files = (files.results || []).map(r => JSON.parse(r.data))
  state.seq = Math.max(
    state.seq,
    ...state.groups.map(g => g.id || 0),
    ...state.items.map(i => i.id || 0),
    ...state.files.map(f => f.id || 0),
  )

  await env.PANEL_KV.put(SNAP_KEY, JSON.stringify(state), { expirationTtl: SNAP_TTL })
  return state
}

const ensureState = async (env, origin) => {
  await bootstrap(env, origin)
  return loadState(env, origin)
}

const bust = (env) => env.PANEL_KV.delete(SNAP_KEY)

const saveMeta = async (env, key, value) => {
  await env.PANEL_DB.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value)).run()
  await bust(env)
}

const saveGroup = async (env, g) => {
  await env.PANEL_DB.prepare('INSERT INTO icon_group(id, sort, data) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET sort = excluded.sort, data = excluded.data')
    .bind(g.id, g.sort ?? 0, JSON.stringify(g)).run()
  await bust(env)
}

const saveItem = async (env, it) => {
  await env.PANEL_DB.prepare('INSERT INTO icon_item(id, group_id, sort, data) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, sort = excluded.sort, data = excluded.data')
    .bind(it.id, it.itemIconGroupId ?? 0, it.sort ?? 0, JSON.stringify(it)).run()
  await bust(env)
}

const saveFile = async (env, f) => {
  await env.PANEL_DB.prepare('INSERT INTO files(id, file_type, data) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET file_type = excluded.file_type, data = excluded.data')
    .bind(f.id, f.fileType || 'icon', JSON.stringify(f)).run()
  await bust(env)
}

async function delRows(env, table, ids) {
  if (!ids.length)
    return
  await env.PANEL_DB.batch(ids.map(id => env.PANEL_DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id)))
  await bust(env)
}

/* ---------------- 鉴权 ---------------- */

function readToken(request) {
  const bearer = request.headers.get('Authorization') || ''
  return request.headers.get('token') || (bearer.startsWith('Bearer ') ? bearer.slice(7) : '')
}

async function authed(request, env) {
  const t = readToken(request)
  if (!t)
    return false
  return Boolean(await env.PANEL_KV.get(`token:${t}`))
}

const PUBLIC = new Set([
  '/panel/userConfig/get',
  '/panel/itemIconGroup/getList',
  '/panel/itemIcon/getListWithGroups',
  '/panel/itemIcon/getListByGroupId',
  '/panel/users/getPublicVisitUser',
  '/file/getList',
  '/about',
  '/notice/getListByDisplayType',
  '/admin/systemSetting/getApplicationSetting',
  '/openness/getDisclaimer',
  '/openness/getAboutDescription',
  '/openness/loginConfig',
])

/* 需要登录的写接口（其余一律放行，避免匿名访客被弹「登录已过期」） */
const MUTATING = [
  '/user/updateInfo',
  '/user/updatePassword',
  '/panel/userConfig/set',
  '/panel/itemIconGroup/edit',
  '/panel/itemIconGroup/deletes',
  '/panel/itemIconGroup/saveSort',
  '/panel/itemIcon/edit',
  '/panel/itemIcon/addMultiple',
  '/panel/itemIcon/deletes',
  '/panel/itemIcon/saveSort',
  '/panel/itemIcon/importOverwrite',
  '/panel/itemIcon/importAppend',
  '/file/deletes',
  '/panel/users/setPublicVisitUser',
  '/panel/users/create',
  '/panel/users/update',
  '/panel/users/deletes',
  '/admin/',
  '/system/update/apply',
  '/system/moduleConfig/save',
  '/notice/',
  '/panel/backup',
]
const needsAuth = (path) => MUTATING.some(p => path === p || path.startsWith(p))

const userView = (s) => ({
  headImage: s.user.headImage || '',
  id: s.user.id || 1,
  name: s.user.name || 'Administrator',
  role: s.user.role || 1,
  userId: s.user.id || 1,
  username: s.user.username || 'admin',
  mail: s.user.mail || '',
  status: 1,
})

export async function onRequest(context) {
  const { request, env, params } = context
  const url = new URL(request.url)
  const path = '/' + (Array.isArray(params.path) ? params.path.join('/') : (params.path || ''))
  const method = request.method.toUpperCase()

  try {
    /* 图片：KV blob */
    if (path.startsWith('/blob/')) {
      const id = path.slice(6)
      const dataUrl = await env.PANEL_KV.get(`blob:${id}`)
      if (!dataUrl)
        return new Response('not found', { status: 404 })
      const [head, b64] = dataUrl.split(',')
      const type = /data:([^;]+)/.exec(head)?.[1] || 'image/png'
      const bin = atob(b64 || '')
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++)
        bytes[i] = bin.charCodeAt(i)
      return new Response(bytes, {
        headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800', 'ETag': `"${id}"` },
      })
    }

    let body = {}
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        body = await request.clone().json()
      }
      catch {
        body = {}
      }
    }

    if (method === 'GET') {
      const s = await ensureState(env, url.origin)
      if (path === '/openness/loginConfig') {
        /* 合并 KV 里保存的 Slogan 与多账号开关，供登录页与多端同步 */
        const slogan = JSON.parse((await env.PANEL_KV.get('setting:slogan')) || '{}')
        const multi = (await env.PANEL_KV.get('setting:multiAccount')) === '1'
        return ok({
          ...s.loginConfig,
          panelSlogan: slogan.panelSlogan || '',
          extensionSlogan: slogan.extensionSlogan || '',
          multiAccountSwitch: multi,
        })
      }
      if (path === '/openness/getDisclaimer' || path === '/openness/getAboutDescription')
        return ok('')
      return ok({})
    }

    /* 登录（密码 = 环境变量 PANEL_PASSWORD） */
    if (path === '/login') {
      const username = String(body.username || '').trim()
      const password = String(body.password || '')
      if (!username || !password)
        return fail('请输入账号和密码', 1004)
      const expect = env.PANEL_PASSWORD || 'laosia-demo'
      if (password !== expect)
        return fail('账号或密码错误', 1002)
      const s = await ensureState(env, url.origin)
      const token = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('')
      await env.PANEL_KV.put(`token:${token}`, '1', { expirationTtl: TOKEN_TTL })
      return ok({ ...userView(s), token, status: 1, role: 1, referralCode: 'DEMO' })
    }

    /* 上传：内容进 KV，元数据进 D1 */
    if (path.startsWith('/file/uploadImg')) {
      if (!(await authed(request, env)))
        return fail('未登录或登录已过期', 1001)
      let file = null
      try {
        file = (await request.formData()).get('imgfile')
      }
      catch {}
      if (!file || typeof file === 'string')
        return fail('未收到图片文件')
      if (file.size > 2_000_000)
        return fail('单张图片上限 2MB')
      const buf = new Uint8Array(await file.arrayBuffer())
      let bin = ''
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
      const id = `up${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      await env.PANEL_KV.put(`blob:${id}`, `data:${file.type || 'image/png'};base64,${btoa(bin)}`)
      const s = await ensureState(env, url.origin)
      const src = `/api/blob/${id}`
      const f = {
        id: nextId(s),
        src,
        path: `uploads/${id}`,
        fileName: file.name || `${id}.png`,
        fileType: url.searchParams.get('fileType') || 'icon',
        method: 'kv',
        ext: (file.name || '').split('.').pop() || 'png',
        createTime: nowISO(),
        updateTime: nowISO(),
        inUse: false,
        refCount: 0,
        refs: [],
      }
      await saveFile(env, f)
      return ok({ imageUrl: src, src, url: src })
    }

    /* 只拦写接口：面板本身可匿名浏览，改动必须带登录令牌 */
    if (needsAuth(path) && !PUBLIC.has(path) && !(await authed(request, env)))
      return fail('未登录或登录已过期', 1001)

    const s = await ensureState(env, url.origin)

    if (path === '/logout') {
      const t = readToken(request)
      if (t)
        await env.PANEL_KV.delete(`token:${t}`)
      return ok({})
    }

    if (path === '/user/getInfo' || path === '/user/getAuthInfo')
      return ok(userView(s))
    if (path === '/user/updateInfo') {
      if (body.name)
        s.user.name = body.name
      if (body.headImage !== undefined)
        s.user.headImage = body.headImage
      await saveMeta(env, 'user', s.user)
      return ok(userView(s))
    }
    if (path === '/user/getReferralCode')
      return ok('DEMO')
    if (path === '/user/updatePassword')
      return fail('密码由 Pages 环境变量 PANEL_PASSWORD 控制')

    if (path === '/about') {
      const slogan = JSON.parse((await env.PANEL_KV.get('setting:slogan')) || '{}')
      return ok({
        ...s.about,
        versionName: '1.0.3',
        versionCode: 103,
        panelSlogan: slogan.panelSlogan || '',
        extensionSlogan: slogan.extensionSlogan || '',
      })
    }
    if (path === '/system/update/check')
      return ok({
        currentVersion: '1.0.3',
        latestVersion: '1.0.3',
        hasUpdate: false,
        canSelfUpdate: false,
        runtimeEnv: 'cloudflare-pages',
        storage: 'd1+kv',
        releaseUrl: 'https://github.com/laosiaa/Laosia-Panel/releases',
        releaseNotes: 'Cloudflare Pages 版：D1 存结构化数据，KV 存图片与登录令牌。',
        publishedAt: nowISO(),
        assetName: '',
        assetSize: 0,
      })
    if (path === '/system/update/apply')
      return fail('Pages 版不支持在线更新')

    if (path === '/notice/getListByDisplayType')
      return ok({ count: 0, list: [] })

    if (path === '/panel/userConfig/get')
      return ok(s.userConfig)
    if (path === '/panel/userConfig/set') {
      s.userConfig = {
        userId: s.userConfig?.userId || 1,
        panel: { ...(s.userConfig?.panel || {}), ...(body.panel || {}) },
        searchEngine: { ...(s.userConfig?.searchEngine || {}), ...(body.searchEngine || {}) },
      }
      await saveMeta(env, 'userConfig', s.userConfig)
      return ok(s.userConfig)
    }

    /* ---- 分组 ---- */
    if (path === '/panel/itemIconGroup/getList') {
      const list = sortBy(s.groups.filter(g => !body.groupType || g.groupType === body.groupType), 'sort')
      return ok({ count: 0, list })
    }
    if (path === '/panel/itemIconGroup/edit') {
      let g
      if (body.id)
        g = s.groups.find(x => x.id === body.id)
      if (!g) {
        g = {
          id: nextId(s),
          createTime: nowISO(),
          sort: body.sort ?? s.groups.length + 1,
          userId: s.user.id || 1,
          title: '新分组',
          icon: 'lucide:folder',
          description: '',
          groupType: 'website',
          isPrivate: false,
        }
        s.groups.push(g)
      }
      Object.assign(g, pick(body, FIELD_GROUP), { updateTime: nowISO() })
      await saveGroup(env, g)
      return ok(body)
    }
    if (path === '/panel/itemIconGroup/deletes') {
      const ids = body.ids || []
      await delRows(env, 'icon_group', ids)
      await delRows(env, 'icon_item', s.items.filter(i => ids.includes(i.itemIconGroupId)).map(i => i.id))
      return ok({})
    }
    if (path === '/panel/itemIconGroup/saveSort') {
      for (const it of body.sortItems || []) {
        const g = s.groups.find(x => x.id === (it.id ?? it.ID))
        if (g) {
          g.sort = it.sort
          await saveGroup(env, g)
        }
      }
      return ok({})
    }

    /* ---- 图标 ---- */
    if (path === '/panel/itemIcon/getListWithGroups') {
      const list = sortBy(s.groups.filter(g => !body.groupType || g.groupType === body.groupType), 'sort')
        .map(g => ({ ...g, items: sortBy(s.items.filter(i => i.itemIconGroupId === g.id), 'sort') }))
      return ok({ count: 0, list })
    }
    if (path === '/panel/itemIcon/getListByGroupId') {
      const list = sortBy(s.items.filter(i => !body.itemIconGroupId || i.itemIconGroupId === body.itemIconGroupId), 'sort')
      return ok({ count: 0, list })
    }
    if (path === '/panel/itemIcon/edit') {
      let it
      if (body.id)
        it = s.items.find(x => x.id === body.id)
      if (!it) {
        it = {
          id: nextId(s),
          createTime: nowISO(),
          sort: s.items.filter(i => i.itemIconGroupId === body.itemIconGroupId).length + 1,
          userId: s.user.id || 1,
        }
        s.items.push(it)
      }
      Object.assign(it, pick(body, FIELD_ITEM), { updateTime: nowISO() })
      await saveItem(env, it)
      return ok(body)
    }
    if (path === '/panel/itemIcon/addMultiple') {
      const list = Array.isArray(body) ? body : (body.items || [])
      for (const src of list) {
        const it = { id: nextId(s), createTime: nowISO(), sort: 99, userId: s.user.id || 1, ...pick(src, FIELD_ITEM) }
        await saveItem(env, it)
      }
      return ok({ count: list.length })
    }
    if (path === '/panel/itemIcon/deletes') {
      await delRows(env, 'icon_item', body.ids || [])
      return ok({})
    }
    if (path === '/panel/itemIcon/saveSort' || path === '/panel/itemIcon/saveSortBatch') {
      const batches = path.endsWith('Batch')
        ? (body.groups || []).map(g => ({ gid: g.itemIconGroupId, items: g.sortItems || [] }))
        : [{ gid: body.itemIconGroupId, items: body.sortItems || [] }]
      for (const b of batches) {
        for (const it of b.items) {
          const item = s.items.find(x => x.id === (it.id ?? it.ID))
          if (item) {
            item.sort = it.sort
            if (b.gid)
              item.itemIconGroupId = b.gid
            await saveItem(env, item)
          }
        }
      }
      return ok({})
    }
    if (path === '/panel/itemIcon/importOverwrite' || path === '/panel/itemIcon/importAppend') {
      let n = 0
      for (const g of body.groups || []) {
        let gid
        const old = path.endsWith('Overwrite') ? s.groups.find(x => x.title === g.title) : null
        if (old) {
          gid = old.id
          await delRows(env, 'icon_item', s.items.filter(i => i.itemIconGroupId === gid).map(i => i.id))
          Object.assign(old, pick(g, FIELD_GROUP))
          await saveGroup(env, old)
        }
        else {
          const ng = { id: nextId(s), createTime: nowISO(), sort: s.groups.length + 1, userId: s.user.id || 1, ...pick(g, FIELD_GROUP) }
          s.groups.push(ng)
          gid = ng.id
          await saveGroup(env, ng)
        }
        for (const it of g.items || []) {
          const ni = { id: nextId(s), createTime: nowISO(), sort: n + 1, itemIconGroupId: gid, userId: s.user.id || 1, ...pick(it, FIELD_ITEM) }
          await saveItem(env, ni)
          n++
        }
      }
      return ok({ groups: (body.groups || []).length, items: n, skippedItems: 0 })
    }

    /* ---- 文件 ---- */
    if (path === '/file/getList') {
      const list = (s.files || []).filter(f => !body.fileType || f.fileType === body.fileType)
      return ok({ count: 0, list })
    }
    if (path === '/file/deletes') {
      const ids = body.ids || []
      const drop = s.files.filter(f => ids.includes(f.id))
      await delRows(env, 'files', ids)
      for (const f of drop) {
        const m = /\/api\/blob\/(.+)$/.exec(f.src || '')
        if (m)
          await env.PANEL_KV.delete(`blob:${m[1]}`)
      }
      return ok({})
    }

    /* ---- 用户 / 系统 ---- */
    if (path === '/panel/users/getList')
      return ok({ count: 1, list: [userView(s)] })
    if (path === '/panel/users/getPublicVisitUser')
      return ok(userView(s))

    /* v1.0.3 新增：多账号开关 / 全局 Slogan（Pages 版单账号，状态存 KV） */
    if (path === '/panel/users/getMultiAccountSwitch') {
      const enabled = (await env.PANEL_KV.get('setting:multiAccount')) === '1'
      return ok({ enabled, totalUserCount: 1 })
    }
    if (path === '/panel/users/setMultiAccountSwitch') {
      const enabled = Boolean(body && body.enabled)
      await env.PANEL_KV.put('setting:multiAccount', enabled ? '1' : '0')
      return ok({ enabled, totalUserCount: 1 })
    }
    if (path === '/panel/users/getSlogan') {
      const slogan = JSON.parse((await env.PANEL_KV.get('setting:slogan')) || '{}')
      return ok({ panelSlogan: slogan.panelSlogan || '', extensionSlogan: slogan.extensionSlogan || '' })
    }
    if (path === '/panel/users/setSlogan') {
      const cur = JSON.parse((await env.PANEL_KV.get('setting:slogan')) || '{}')
      const next = {
        panelSlogan: body && body.panelSlogan !== undefined ? String(body.panelSlogan) : (cur.panelSlogan || ''),
        extensionSlogan: body && body.extensionSlogan !== undefined ? String(body.extensionSlogan) : (cur.extensionSlogan || ''),
      }
      await env.PANEL_KV.put('setting:slogan', JSON.stringify(next))
      return ok(next)
    }
    if (path === '/panel/users/deletes')
      return ok({ remainingUserCount: 1, multiAccountSwitch: false })
    if (path === '/system/extension/latest')
      return ok({
        tagName: '',
        version: '',
        assetName: 'laosia-panel-extension.zip',
        assetSize: 0,
        downloadUrl: '/laosia-panel-extension.zip',
        releaseUrl: 'https://github.com/laosiaa/Laosia-Panel/releases',
      })

    if (path.startsWith('/panel/users/'))
      return ok(userView(s))
    if (path === '/admin/systemSetting/getApplicationSetting')
      return ok({ appName: 'Laosia-Panel', version: '1.0.3', runtimeEnv: 'cloudflare-pages', storage: 'd1+kv' })
    if (path === '/admin/systemSetting/getEmail')
      return ok({ host: '', port: 465, userName: '', password: '', from: '' })
    if (path === '/admin/roleManage/getSystemList')
      return ok({ count: 0, list: [] })
    if (path === '/admin/roleManage/getInfo')
      return ok({ menus: [], buttons: [] })
    if (path.startsWith('/system/moduleConfig'))
      return ok({})
    if (path.startsWith('/panel/backup'))
      return fail('Pages 版不支持备份导入导出')

    return ok({})
  }
  catch (err) {
    return fail(`接口异常：${err && err.message ? err.message : err}`, 500)
  }
}
