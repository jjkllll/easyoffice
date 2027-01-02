const TOKEN_KEY = 'eo_admin_token'

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  tab: 'overview',
  users: { page: 1, q: '', status: '' },
  sessions: { page: 1, activeOnly: true },
  devices: { page: 1, scope: 'unregistered', q: '' },
  ipbuckets: { page: 1 },
  updates: { policy: null, loading: false },
  freeTokens: { item: null, loading: false },
  features: { item: null, cosConfigured: false },
  localModels: { item: null },
  home: { versionLabel: '', versionNote: '', downloads: [], videos: [] },
  automation: { llm: null, jobs: [], runs: [] },
  apiModels: { item: null },
  fileBed: { item: null, uploading: false },
  data: { collections: [], collection: '', table: '', label: '', page: 1, q: '' },
  detailUserId: null,
}

const $ = (sel) => document.querySelector(sel)

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') node.className = v
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v)
    else node.setAttribute(k, String(v))
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue
    node.append(child.nodeType ? child : document.createTextNode(String(child)))
  }
  return node
}

function btn(label, cls, onclick) {
  return h('button', { class: `btn ${cls}`, type: 'button', onclick }, label)
}

function badge(text, cls = '') {
  return h('span', { class: `badge ${cls}`.trim() }, text)
}

function emptyRow(colspan, text = '暂无数据') {
  return h('tr', {}, h('td', { class: 'empty', colspan }, text))
}

function dataTable(headers, rows) {
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          headers.map((t) => h('th', {}, t)),
        ),
      ),
      h('tbody', {}, rows),
    ),
  )
}

function shortId(id, head = 8) {
  const s = String(id ?? '')
  if (!s) return '—'
  if (s.length <= head + 6) return s
  return `${s.slice(0, head)}…`
}

function monoTitle(id) {
  const s = String(id ?? '')
  if (!s) return '—'
  return h('span', { class: 'mono', title: s }, shortId(s))
}

function fmtTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟`
  const hh = Math.floor(m / 60)
  const rm = m % 60
  if (hh < 24) return rm ? `${hh} 小时 ${rm} 分` : `${hh} 小时`
  const d = Math.floor(hh / 24)
  const rh = hh % 24
  return rh ? `${d} 天 ${rh} 小时` : `${d} 天`
}

// ---------- 提示 ----------

let toastTimer = null
function toast(message, isError = false) {
  const node = $('#toast')
  node.textContent = message
  node.classList.toggle('error', isError)
  node.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => node.classList.add('hidden'), 2600)
}

// ---------- API ----------

function handleUnauthorized() {
  state.token = ''
  localStorage.removeItem(TOKEN_KEY)
  closeDetail()
  showLogin('登录已失效，请重新登录')
}

async function api(path, options = {}) {
  const headers = {}
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (state.token) headers.Authorization = `Bearer ${state.token}`
  let res
  try {
    res = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
  } catch {
    throw new Error('网络请求失败，请检查网络或服务是否可用')
  }
  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `请求失败（${res.status}）`)
    err.status = res.status
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      handleUnauthorized()
    }
    throw err
  }
  return data
}

// ---------- 登录 ----------

function showLoginError(message) {
  const err = $('#login-error')
  if (message) {
    err.textContent = message
    err.classList.remove('hidden')
  } else {
    err.textContent = ''
    err.classList.add('hidden')
  }
}

function showLogin(message) {
  $('#app-view').classList.add('hidden')
  $('#login-view').classList.remove('hidden')
  showLoginError(message)
}

function showApp(email) {
  $('#login-view').classList.add('hidden')
  $('#app-view').classList.remove('hidden')
  $('#me-email').textContent = email
  switchTab('overview')
}

let cooldownTimer = null
function startCooldown(seconds) {
  const button = $('#send-code-btn')
  let left = seconds
  clearInterval(cooldownTimer)
  button.disabled = true
  button.textContent = `${left}s 后重发`
  cooldownTimer = setInterval(() => {
    left -= 1
    if (left <= 0) {
      clearInterval(cooldownTimer)
      button.disabled = false
      button.textContent = '重新获取验证码'
      return
    }
    button.textContent = `${left}s 后重发`
  }, 1000)
}

async function sendLoginCode() {
  const email = $('#login-email').value.trim()
  if (!email) {
    showLoginError('请输入邮箱')
    return
  }
  showLoginError('')
  const tip = $('#dev-code-tip')
  tip.classList.add('hidden')
  const button = $('#send-code-btn')
  button.disabled = true
  try {
    const data = await api('/api/auth/code', { method: 'POST', body: { email } })
    if (data.devCode) {
      tip.textContent = `开发环境验证码：${data.devCode}（${data.ttlMin} 分钟内有效）`
      tip.classList.remove('hidden')
      $('#login-code').value = data.devCode
    } else {
      tip.textContent = `验证码已发送到邮箱，${data.ttlMin} 分钟内有效`
      tip.classList.remove('hidden')
    }
    startCooldown(60)
  } catch (err) {
    button.disabled = false
    showLoginError(err.message)
  }
}

async function finishLogin(data) {
  if (!data.user?.isAdmin) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${data.token}` },
      })
    } catch {
      // 忽略回收失败
    }
    showLoginError('该账号不是管理员，无法访问后台')
    return false
  }
  state.token = data.token
  localStorage.setItem(TOKEN_KEY, data.token)
  $('#login-password').value = ''
  const codeInput = $('#login-code')
  if (codeInput) codeInput.value = ''
  const codeTip = $('#dev-code-tip')
  if (codeTip) codeTip.classList.add('hidden')
  clearInterval(cooldownTimer)
  const sendBtn = $('#send-code-btn')
  if (sendBtn) {
    sendBtn.disabled = false
    sendBtn.textContent = '获取验证码'
  }
  showApp(data.user.email)
  return true
}

async function submitPasswordLogin(event) {
  event.preventDefault()
  const email = $('#login-email').value.trim()
  const password = $('#login-password').value
  if (!email) {
    showLoginError('请输入邮箱')
    return
  }
  if (!password) {
    showLoginError('请输入管理密码')
    return
  }
  const button = $('#password-login-btn')
  button.disabled = true
  showLoginError('')
  try {
    const data = await api('/api/auth/admin-login', { method: 'POST', body: { email, password } })
    await finishLogin(data)
  } catch (err) {
    showLoginError(err.message)
  } finally {
    button.disabled = false
  }
}

async function submitCodeLogin() {
  const email = $('#login-email').value.trim()
  const code = $('#login-code').value.trim()
  if (!email) {
    showLoginError('请输入邮箱')
    return
  }
  if (!/^\d{6}$/.test(code)) {
    showLoginError('请输入 6 位数字验证码')
    return
  }
  const button = $('#code-login-btn')
  button.disabled = true
  showLoginError('')
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { email, code } })
    await finishLogin(data)
  } catch (err) {
    showLoginError(err.message)
  } finally {
    button.disabled = false
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' })
  } catch {
    // 会话可能已失效，直接回登录页
  }
  state.token = ''
  localStorage.removeItem(TOKEN_KEY)
  closeDetail()
  showLogin('')
}

// ---------- 分页 ----------

function renderPager(container, data, onPage) {
  container.replaceChildren()
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.limit || 1)))
  const page = data.page || 1
  const info = h(
    'span',
    { class: 'muted' },
    `共 ${data.total ?? 0} 条 · 第 ${page}/${totalPages} 页`,
  )
  const prev = h(
    'button',
    {
      class: 'btn secondary small',
      type: 'button',
      disabled: page <= 1,
      onclick: () => onPage(page - 1),
    },
    '上一页',
  )
  const next = h(
    'button',
    {
      class: 'btn secondary small',
      type: 'button',
      disabled: page >= totalPages,
      onclick: () => onPage(page + 1),
    },
    '下一页',
  )
  container.append(info, h('div', { class: 'pager-btns' }, prev, next))
}

// ---------- 概览 ----------

async function loadOverview() {
  try {
    const data = await api('/api/admin/overview')
    const cards = [
      {
        title: '注册用户',
        value: data.users.total,
        sub: `正常 ${data.users.active} · 禁用 ${data.users.disabled} · 今日新增 ${data.users.today}`,
      },
      {
        title: '今日登录用户',
        value: data.users.activeToday,
        sub: `当前有效会话 ${data.sessions.active}`,
      },
      {
        title: '注册设备',
        value: data.devices.registered,
        sub: `设备总计 ${data.devices.total}`,
      },
      {
        title: '未注册设备',
        value: data.devices.unregistered,
        sub: `今日活跃设备 ${data.devices.activeToday}`,
      },
      {
        title: '设备启动次数',
        value: data.devices.launchesTotal,
        sub: `累计使用时长 ${fmtDuration(data.devices.activeSecTotal)}`,
      },
      {
        title: 'IP 兜底记录',
        value: data.ipBuckets.total,
        sub: `命中 ${data.ipBuckets.hitsTotal} 次 · 估算时长 ${fmtDuration(data.ipBuckets.activeSecTotal)}`,
      },
    ]
    $('#overview-cards').replaceChildren(
      ...cards.map((c) =>
        h(
          'div',
          { class: 'card stat' },
          h('div', { class: 'stat-title' }, c.title),
          h('div', { class: 'stat-value' }, String(c.value ?? 0)),
          h('div', { class: 'stat-sub muted' }, c.sub),
        ),
      ),
    )
    $('#overview-generated').textContent = `数据生成时间：${fmtTime(data.generatedAt)}`
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

// ---------- 注册用户 ----------

async function loadUsers() {
  try {
    const params = new URLSearchParams({
      page: String(state.users.page),
      limit: '20',
    })
    if (state.users.q) params.set('q', state.users.q)
    if (state.users.status) params.set('status', state.users.status)
    const data = await api(`/api/admin/users?${params}`)
    const body = $('#users-body')
    if (!data.items.length) {
      body.replaceChildren(emptyRow(12, '暂无注册用户'))
    } else {
      body.replaceChildren(
        ...data.items.map((u) => {
          const toggleLabel = u.status === 'active' ? '禁用' : '启用'
          const toggleCls = u.status === 'active' ? 'danger tiny' : 'secondary tiny'
          return h(
            'tr',
            {},
            h('td', {}, u.seq !== undefined ? String(u.seq) : '—'),
            h('td', {}, u.email, u.isAdmin ? [' ', badge('管理员')] : null),
            h('td', {}, u.status === 'active' ? badge('正常', 'ok') : badge('已禁用', 'danger')),
            h('td', {}, fmtTime(u.createdAt)),
            h('td', {}, u.registerIp || '—'),
            h(
              'td',
              { title: u.lastLoginIp ? `最近登录 IP：${u.lastLoginIp}` : '' },
              fmtTime(u.lastLoginAt),
            ),
            h('td', {}, String(u.loginCount ?? 0)),
            h('td', {}, String(u.deviceCount ?? 0)),
            h('td', {}, String(u.launches ?? 0)),
            h('td', {}, fmtDuration(u.activeSec)),
            h('td', {}, String(u.activeSessions ?? 0)),
            h(
              'td',
              { class: 'actions' },
              btn('详情', 'secondary tiny', () => openUserDetail(u.userId)),
              btn(toggleLabel, toggleCls, () => toggleUser(u)),
              btn('删除', 'danger tiny', () => deleteUser(u)),
            ),
          )
        }),
      )
    }
    renderPager($('#users-pager'), data, (page) => {
      state.users.page = page
      loadUsers()
    })
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function toggleUser(user) {
  const next = user.status === 'active' ? 'disabled' : 'active'
  const actionText = next === 'disabled' ? '禁用' : '启用'
  if (
    next === 'disabled' &&
    !window.confirm(`确定禁用 ${user.email}？禁用后该账号无法登录，并被踢下线。`)
  ) {
    return
  }
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.userId)}`, {
      method: 'PATCH',
      body: { status: next },
    })
    toast(`已${actionText} ${user.email}`)
    await loadUsers()
    if (state.detailUserId === user.userId) await openUserDetail(user.userId)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function deleteUser(user) {
  if (
    !window.confirm(
      `确定删除用户 ${user.email}？\n将同时删除其全部会话，并解绑名下设备（设备回到未注册列表）。此操作不可恢复。`,
    )
  ) {
    return
  }
  try {
    const data = await api(`/api/admin/users/${encodeURIComponent(user.userId)}`, {
      method: 'DELETE',
    })
    toast(`已删除 ${user.email}，解绑设备 ${data.unboundDevices ?? 0} 台`)
    if (state.detailUserId === user.userId) closeDetail()
    await loadUsers()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function closeDetail() {
  state.detailUserId = null
  const panel = $('#user-detail')
  panel.classList.add('hidden')
  panel.replaceChildren()
}

async function openUserDetail(userId) {
  try {
    const data = await api(`/api/admin/users/${encodeURIComponent(userId)}`)
    const detail = data.item
    state.detailUserId = userId
    renderUserDetail(detail)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function renderUserDetail(detail) {
  const panel = $('#user-detail')
  const meta = [
    ['用户 ID', detail.userId],
    ['序号', detail.seq !== undefined ? String(detail.seq) : '—'],
    ['状态', detail.status === 'active' ? '正常' : '已禁用'],
    ['注册时间', fmtTime(detail.createdAt)],
    ['注册 IP', detail.registerIp || '—'],
    ['最近登录', fmtTime(detail.lastLoginAt)],
    ['最近登录 IP', detail.lastLoginIp || '—'],
    ['登录次数', String(detail.loginCount ?? 0)],
    ['设备数', String(detail.deviceCount ?? 0)],
    ['启动次数', String(detail.launches ?? 0)],
    ['使用时长', fmtDuration(detail.activeSec)],
    ['有效会话', String(detail.activeSessions ?? 0)],
  ]
  if (detail.disabledAt) meta.push(['禁用时间', fmtTime(detail.disabledAt)])

  const deviceRows = detail.devices.length
    ? detail.devices.map((d) =>
        h(
          'tr',
          {},
          h('td', {}, monoTitle(d._id)),
          h('td', {}, d.lastIp || '—'),
          h('td', {}, d.lastVersion || '—'),
          h(
            'td',
            {},
            d.platform ? (d.osVersion ? `${d.platform} / ${d.osVersion}` : d.platform) : '—',
          ),
          h('td', {}, String(d.launches ?? 0)),
          h('td', {}, String(d.heartbeats ?? 0)),
          h('td', {}, fmtDuration(d.activeSec)),
          h('td', {}, fmtTime(d.lastSeenAt)),
        ),
      )
    : [emptyRow(8, '该用户暂无绑定设备')]

  const sessionRows = detail.sessions.length
    ? detail.sessions.map((s) =>
        h(
          'tr',
          {},
          h('td', {}, monoTitle(s.deviceId || '—')),
          h('td', {}, s.ip || '—'),
          h('td', {}, fmtTime(s.createdAt)),
          h('td', {}, fmtTime(s.expiresAt)),
          h('td', {}, s.active ? badge('有效', 'ok') : badge('已失效')),
          h(
            'td',
            { class: 'actions' },
            s.active ? btn('踢下线', 'danger tiny', () => kickSession(s.id, detail.userId)) : '—',
          ),
        ),
      )
    : [emptyRow(6, '该用户暂无会话')]

  panel.replaceChildren(
    h(
      'div',
      { class: 'detail-head' },
      h('h3', {}, `${detail.email}${detail.isAdmin ? '（管理员）' : ''}`),
      h('div', { class: 'toolbar' }, btn('关闭', 'secondary small', closeDetail)),
    ),
    h(
      'div',
      { class: 'detail-meta' },
      meta.map(([k, v]) => h('span', {}, `${k}：${v}`)),
    ),
    h('h3', {}, `名下设备（${detail.devices.length}）`),
    dataTable(
      ['设备编号', '最近 IP', '版本', '平台', '启动', '心跳', '使用时长', '最近活跃'],
      deviceRows,
    ),
    h('h3', {}, `会话记录（${detail.sessions.length}）`),
    dataTable(['设备编号', 'IP', '创建时间', '到期时间', '状态', '操作'], sessionRows),
  )
  panel.classList.remove('hidden')
}

// ---------- 会话 ----------

async function loadSessions() {
  try {
    const params = new URLSearchParams({
      page: String(state.sessions.page),
      limit: '30',
      activeOnly: state.sessions.activeOnly ? '1' : '0',
    })
    const data = await api(`/api/admin/sessions?${params}`)
    const body = $('#sessions-body')
    if (!data.items.length) {
      body.replaceChildren(emptyRow(8, '暂无会话记录'))
    } else {
      body.replaceChildren(
        ...data.items.map((s) =>
          h(
            'tr',
            {},
            h('td', {}, s.email || '—'),
            h('td', {}, monoTitle(s.userId)),
            h('td', {}, monoTitle(s.deviceId || '—')),
            h('td', {}, s.ip || '—'),
            h('td', {}, fmtTime(s.createdAt)),
            h('td', {}, fmtTime(s.expiresAt)),
            h('td', {}, s.active ? badge('有效', 'ok') : badge('已失效')),
            h(
              'td',
              { class: 'actions' },
              btn(s.active ? '踢下线' : '删除', 'danger tiny', () => kickSession(s.id)),
            ),
          ),
        ),
      )
    }
    renderPager($('#sessions-pager'), data, (page) => {
      state.sessions.page = page
      loadSessions()
    })
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function kickSession(sessionId, detailUserId) {
  if (!window.confirm('确定移除该会话？用户需要重新登录。')) return
  try {
    await api(`/api/admin/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
    toast('会话已移除')
    if (detailUserId) {
      await openUserDetail(detailUserId)
      await loadUsers()
    } else {
      await loadSessions()
    }
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

// ---------- 设备记录 ----------

async function loadDevices() {
  try {
    const params = new URLSearchParams({
      page: String(state.devices.page),
      limit: '20',
      scope: state.devices.scope,
    })
    if (state.devices.q) params.set('q', state.devices.q)
    const data = await api(`/api/admin/devices?${params}`)
    const body = $('#devices-body')
    if (!data.items.length) {
      body.replaceChildren(emptyRow(10, '暂无设备记录'))
    } else {
      body.replaceChildren(
        ...data.items.map((d) =>
          h(
            'tr',
            {},
            h('td', {}, monoTitle(d._id)),
            h(
              'td',
              {},
              d.registered
                ? [badge('已注册', 'ok'), ' ', d.email || monoTitle(d.userId) || '—']
                : badge('未注册'),
            ),
            h('td', {}, d.lastIp || '—'),
            h('td', {}, d.lastVersion || '—'),
            h(
              'td',
              { title: d.osVersion ? `系统版本：${d.osVersion}` : '' },
              d.platform ? `${d.platform}${d.arch ? ` / ${d.arch}` : ''}` : d.arch || '—',
            ),
            h('td', {}, String(d.launches ?? 0)),
            h('td', {}, String(d.heartbeats ?? 0)),
            h('td', {}, fmtDuration(d.activeSec)),
            h('td', {}, fmtTime(d.lastSeenAt)),
            h(
              'td',
              { class: 'actions' },
              btn('删除', 'danger tiny', () => deleteDevice(d)),
            ),
          ),
        ),
      )
    }
    renderPager($('#devices-pager'), data, (page) => {
      state.devices.page = page
      loadDevices()
    })
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function deleteDevice(device) {
  const label = device.email ? `${device._id}（${device.email}）` : device._id
  if (!window.confirm(`确定删除设备记录 ${label}？此操作不可恢复。`)) return
  try {
    await api(`/api/admin/devices/${encodeURIComponent(device._id)}`, { method: 'DELETE' })
    toast('设备记录已删除')
    await loadDevices()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

// ---------- IP 兜底 ----------

async function loadIpBuckets() {
  try {
    const params = new URLSearchParams({
      page: String(state.ipbuckets.page),
      limit: '50',
    })
    const data = await api(`/api/admin/ip-buckets?${params}`)
    const body = $('#ipbuckets-body')
    if (!data.items.length) {
      body.replaceChildren(emptyRow(6, '暂无 IP 兜底记录'))
    } else {
      body.replaceChildren(
        ...data.items.map((item) =>
          h(
            'tr',
            {},
            h('td', {}, monoTitle(item._id)),
            h('td', {}, fmtTime(item.firstSeenAt)),
            h('td', {}, fmtTime(item.lastSeenAt)),
            h('td', {}, String(item.hits ?? 0)),
            h('td', {}, fmtDuration(item.activeSec)),
            h(
              'td',
              { class: 'actions' },
              btn('删除', 'danger tiny', () => deleteIpBucket(item)),
            ),
          ),
        ),
      )
    }
    renderPager($('#ipbuckets-pager'), data, (page) => {
      state.ipbuckets.page = page
      loadIpBuckets()
    })
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function deleteIpBucket(item) {
  if (!window.confirm(`确定删除该 IP 兜底记录？此操作不可恢复。`)) return
  try {
    await api(`/api/admin/ip-buckets/${encodeURIComponent(item._id)}`, { method: 'DELETE' })
    toast('IP 记录已删除')
    await loadIpBuckets()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

// ---------- 更新管理 ----------

function syncUpdatesVisibility() {
  $('#upd-push-detail').classList.toggle('disabled', !$('#upd-push-enabled').checked)
  $('#upd-force-fields').classList.toggle('disabled', !$('#upd-force-enabled').checked)
}

function fillUpdatesForm(policy) {
  const push = policy.push ?? {}
  const force = policy.force ?? {}
  $('#upd-push-enabled').checked = !!push.enabled
  $('#upd-push-default-channel').value = push.defaultChannel === 'beta' ? 'beta' : 'stable'
  $('#upd-push-interval').value = String(push.checkIntervalHours ?? 4)
  $('#upd-push-autocheck').checked = !!push.autoCheckDefault
  $('#upd-push-silent').checked = !!push.silentInstallDefault
  for (const ch of ['stable', 'beta']) {
    const cfg = push.channels?.[ch] ?? {}
    $(`#upd-push-${ch}-enabled`).checked = !!cfg.enabled
    $(`#upd-push-${ch}-latest`).value = cfg.latestVersion ?? ''
    $(`#upd-push-${ch}-notes`).value = cfg.notes ?? ''
    $(`#upd-push-${ch}-published`).value = cfg.publishedAt ?? ''
    $(`#upd-push-${ch}-rollout`).value = String(cfg.rolloutPercent ?? 100)
  }
  $('#upd-force-enabled').checked = !!force.enabled
  for (const ch of ['stable', 'beta']) {
    $(`#upd-force-${ch}-min`).value = force.channels?.[ch]?.minVersion ?? ''
  }
  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const arch of ['x64', 'arm64', 'ia32']) {
      $(`#upd-force-${platform}-${arch}`).value =
        force.platforms?.[platform]?.[arch]?.minVersion ?? ''
    }
  }
  $('#upd-force-blocked').value = (force.blockedVersions ?? []).join('\n')
  const meta = $('#upd-meta')
  if (policy.updatedAt && new Date(policy.updatedAt).getTime() > 0) {
    meta.textContent = policy.updatedBy
      ? `最近保存：${fmtTime(policy.updatedAt)}（${policy.updatedBy}）`
      : `最近保存：${fmtTime(policy.updatedAt)}`
  } else {
    meta.textContent = '当前为默认设置（尚未保存过）'
  }
  syncUpdatesVisibility()
}

async function loadUpdates() {
  if (state.updates.loading) return
  state.updates.loading = true
  try {
    const data = await api('/api/admin/update-policy')
    state.updates.policy = data.item
    fillUpdatesForm(data.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    state.updates.loading = false
  }
}

function readValue(selector) {
  return $(selector).value.trim()
}

function collectUpdates() {
  const checkIntervalHours = Number(readValue('#upd-push-interval'))
  if (!Number.isFinite(checkIntervalHours) || checkIntervalHours < 1 || checkIntervalHours > 168) {
    throw new Error('检查间隔需为 1~168 的数字')
  }
  const channels = {}
  for (const ch of ['stable', 'beta']) {
    const rolloutPercent = Number(readValue(`#upd-push-${ch}-rollout`))
    if (!Number.isInteger(rolloutPercent) || rolloutPercent < 0 || rolloutPercent > 100) {
      throw new Error(`${ch} 通道灰度比例需为 0~100 的整数`)
    }
    channels[ch] = {
      enabled: $(`#upd-push-${ch}-enabled`).checked,
      latestVersion: readValue(`#upd-push-${ch}-latest`),
      notes: $(`#upd-push-${ch}-notes`).value.trim(),
      publishedAt: readValue(`#upd-push-${ch}-published`),
      rolloutPercent,
    }
  }
  const forceChannels = {}
  for (const ch of ['stable', 'beta']) {
    forceChannels[ch] = { minVersion: readValue(`#upd-force-${ch}-min`) }
  }
  const platforms = {}
  for (const platform of ['win32', 'darwin', 'linux']) {
    platforms[platform] = {}
    for (const arch of ['x64', 'arm64', 'ia32']) {
      platforms[platform][arch] = { minVersion: readValue(`#upd-force-${platform}-${arch}`) }
    }
  }
  const blockedVersions = $('#upd-force-blocked')
    .value.split(/[\s,，;；]+/)
    .map((v) => v.trim())
    .filter(Boolean)
  return {
    push: {
      enabled: $('#upd-push-enabled').checked,
      defaultChannel: $('#upd-push-default-channel').value,
      checkIntervalHours,
      autoCheckDefault: $('#upd-push-autocheck').checked,
      silentInstallDefault: $('#upd-push-silent').checked,
      channels,
    },
    force: {
      enabled: $('#upd-force-enabled').checked,
      channels: forceChannels,
      platforms,
      blockedVersions,
    },
  }
}

function formatPreviewResult(r) {
  const parts = []
  parts.push(
    `通道 ${r.channel}${r.platform ? ` · 平台 ${r.platform}` : ''}${r.arch ? ` · 架构 ${r.arch}` : ''}：` +
      `低于 ${r.minVersion} 的设备约 ${r.affected} 台（共 ${r.totalDevices} 台设备记录，扫描 ${r.scanned} 台）`,
  )
  if (r.unknownVersion) parts.push(`版本未知的设备：${r.unknownVersion} 台（未计入）`)
  if (r.missingArch) parts.push(`缺少架构字段的设备：${r.missingArch} 台（未计入）`)
  if (r.truncated) parts.push('设备数量超过扫描上限（5000 台），结果可能偏低，仅供参考')
  parts.push('说明：版本来自设备最近一次心跳；设备记录不含更新通道字段，通道仅作标记。')
  return parts
}

async function previewUpdates() {
  const minVersion = readValue('#upd-preview-min')
  if (!minVersion) {
    toast('请输入要预览的 minVersion', true)
    return
  }
  const params = new URLSearchParams({
    minVersion,
    channel: $('#upd-preview-channel').value,
  })
  const platform = $('#upd-preview-platform').value
  const arch = $('#upd-preview-arch').value
  if (platform) params.set('platform', platform)
  if (arch) params.set('arch', arch)
  const box = $('#upd-preview-result')
  box.replaceChildren('正在估算受影响设备…')
  box.classList.remove('hidden')
  try {
    const result = await api(`/api/admin/update-policy/preview?${params}`)
    box.replaceChildren(...formatPreviewResult(result).map((line) => h('div', {}, line)))
  } catch (err) {
    box.replaceChildren(`预览失败：${err.message}`)
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveUpdates() {
  let payload
  try {
    payload = collectUpdates()
  } catch (err) {
    toast(err.message, true)
    return
  }
  const defaultChannel = payload.push.defaultChannel === 'beta' ? 'beta' : 'stable'
  const lines = [
    `更新推送：${payload.push.enabled ? '开启' : '关闭'}（默认通道 ${defaultChannel}，检查间隔 ${payload.push.checkIntervalHours} 小时）`,
    `强制更新兜底：${payload.force.enabled ? '开启' : '关闭'}`,
  ]
  if (payload.force.enabled) {
    lines.push('命中强更不会限制用户使用应用，仅在后台静默下载并在应用退出时自动安装。')
    for (const ch of ['stable', 'beta']) {
      const minVersion = payload.force.channels[ch].minVersion
      if (!minVersion) continue
      try {
        const params = new URLSearchParams({ minVersion, channel: ch })
        const r = await api(`/api/admin/update-policy/preview?${params}`)
        lines.push(
          `受影响设备估算（${ch} < ${minVersion}）：约 ${r.affected} 台 / 共 ${r.totalDevices} 台` +
            (r.truncated ? '（已截断，仅供参考）' : ''),
        )
      } catch (err) {
        lines.push(`受影响设备估算（${ch}）失败：${err.message}`)
      }
    }
  }
  if (!window.confirm(`${lines.join('\n')}\n\n确定保存更新设置？`)) return
  const button = $('#upd-save-btn')
  button.disabled = true
  try {
    const data = await api('/api/admin/update-policy', { method: 'PUT', body: payload })
    state.updates.policy = data.item
    fillUpdatesForm(data.item)
    toast('更新设置已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

// ---------- 数据 ----------

let dataEditorState = null

function dataDocPreview(doc) {
  const copy = { ...doc }
  delete copy._id
  const text = JSON.stringify(copy)
  return text.length > 180 ? `${text.slice(0, 180)}…` : text
}

async function loadDataCollections() {
  try {
    const data = await api('/api/admin/data/collections')
    state.data.collections = data.items ?? []
    renderDataCollections()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function renderDataCollections() {
  $('#data-collections').replaceChildren(
    ...state.data.collections.map((col) =>
      h(
        'button',
        {
          class: `data-col-btn${col.name === state.data.collection ? ' active' : ''}`,
          type: 'button',
          title: col.name,
          onclick: () => selectDataCollection(col.name),
        },
        h(
          'span',
          { class: 'data-col-name' },
          h('span', {}, col.label || col.name),
          h('span', { class: 'data-col-table' }, col.table || `eo_${col.name}`),
        ),
        h('span', { class: 'count' }, String(col.count ?? 0)),
      ),
    ),
  )
}

async function loadDataTab() {
  await loadDataCollections()
  if (!state.data.collection && state.data.collections.length) {
    const first =
      state.data.collections.find((col) => col.name === 'users') ?? state.data.collections[0]
    await selectDataCollection(first.name)
  } else if (state.data.collection) {
    await loadDataCollection()
  }
}

async function selectDataCollection(name) {
  const col = state.data.collections.find((item) => item.name === name)
  state.data.collection = name
  state.data.label = col?.label || name
  state.data.table = col?.table || `eo_${name}`
  state.data.page = 1
  state.data.q = ''
  $('#data-q').value = ''
  $('#data-title').textContent = `${state.data.label}（表 ${state.data.table}）`
  renderDataCollections()
  closeDataEditor()
  await loadDataCollection()
}

async function loadDataCollection() {
  const name = state.data.collection
  if (!name) return
  try {
    const params = new URLSearchParams({
      page: String(state.data.page),
      limit: '20',
    })
    if (state.data.q) params.set('q', state.data.q)
    const data = await api(`/api/admin/data/${encodeURIComponent(name)}?${params}`)
    if (data.table) {
      state.data.table = data.table
      $('#data-title').textContent = `${data.label || state.data.label}（表 ${data.table}）`
    }
    const rows = data.items.length
      ? data.items.map((doc) =>
          h(
            'tr',
            {},
            h('td', {}, monoTitle(doc._id)),
            h(
              'td',
              { class: 'data-preview' },
              h('span', { class: 'mono', title: JSON.stringify(doc) }, dataDocPreview(doc)),
            ),
            h(
              'td',
              { class: 'actions' },
              btn('查看 / 编辑', 'secondary tiny', () => openDataEditor(doc)),
            ),
          ),
        )
      : [emptyRow(3, '暂无数据')]
    $('#data-table-wrap').replaceChildren(dataTable(['_id', '数据（预览）', '操作'], rows))
    renderPager($('#data-pager'), data, (page) => {
      state.data.page = page
      loadDataCollection()
    })
    $('#data-meta').textContent = `共 ${data.total ?? 0} 条`
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function openDataEditor(doc) {
  dataEditorState = { id: doc._id, isNew: false }
  const copy = { ...doc }
  delete copy._id
  $('#data-editor-title').textContent = `编辑 ${state.data.table} / ${doc._id}`
  $('#data-id').value = doc._id
  $('#data-id').disabled = true
  $('#data-json').value = JSON.stringify(copy, null, 2)
  $('#data-delete-btn').style.display = ''
  $('#data-editor-note').textContent =
    '上方 _id 对应数据库 id 列（编辑时不可改）；下方 JSON 对应 data 列整份内容：从 JSON 里删掉的字段会从数据库删除。'
  $('#data-editor').classList.remove('hidden')
}

function openNewDataEditor() {
  if (!state.data.collection) {
    toast('请先选择集合', true)
    return
  }
  dataEditorState = { id: null, isNew: true }
  $('#data-editor-title').textContent = `新建 ${state.data.table} 记录`
  $('#data-id').value = ''
  $('#data-id').disabled = false
  $('#data-json').value = '{\n  \n}'
  $('#data-delete-btn').style.display = 'none'
  $('#data-editor-note').textContent =
    '_id 写入数据库 id 列；JSON 写入 data 列（顶层必须是对象，不含 _id 字段）。'
  $('#data-editor').classList.remove('hidden')
}

function closeDataEditor() {
  dataEditorState = null
  $('#data-editor').classList.add('hidden')
}

async function saveDataDoc() {
  if (!dataEditorState) return
  const id = $('#data-id').value.trim()
  if (!id) {
    toast('请填写 _id', true)
    return
  }
  let parsed
  try {
    parsed = JSON.parse($('#data-json').value)
  } catch (err) {
    toast(`JSON 解析失败：${err.message}`, true)
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    toast('JSON 顶层必须是对象', true)
    return
  }
  if ('_id' in parsed && parsed._id !== id) {
    toast('JSON 里的 _id 与输入框不一致，请移除 JSON 里的 _id 字段', true)
    return
  }
  const payloadData = { ...parsed }
  delete payloadData._id
  const name = state.data.collection
  const isNew = dataEditorState.isNew
  try {
    const data = isNew
      ? await api(`/api/admin/data/${encodeURIComponent(name)}`, {
          method: 'POST',
          body: { id, data: payloadData },
        })
      : await api(`/api/admin/data/${encodeURIComponent(name)}/item`, {
          method: 'PUT',
          body: { id, data: payloadData },
        })
    toast(isNew ? '文档已创建' : '文档已保存')
    if (isNew) {
      dataEditorState = { id, isNew: false }
      $('#data-editor-title').textContent = `编辑 ${state.data.table || `eo_${name}`} / ${id}`
      $('#data-id').disabled = true
      $('#data-delete-btn').style.display = ''
    }
    if (data.item) {
      const copy = { ...data.item }
      delete copy._id
      $('#data-json').value = JSON.stringify(copy, null, 2)
    }
    await loadDataCollections()
    await loadDataCollection()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function deleteDataDoc() {
  if (!dataEditorState || dataEditorState.isNew) return
  const { id } = dataEditorState
  const name = state.data.collection
  if (!window.confirm(`确定删除 ${name} 集合中的文档 ${id}？此操作不可恢复。`)) return
  try {
    await api(`/api/admin/data/${encodeURIComponent(name)}/item?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
    toast('文档已删除')
    closeDataEditor()
    await loadDataCollections()
    await loadDataCollection()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

// ---------- 免费 Token 目录 ----------

let ftSelectedId = null

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function readFreeTokenForm() {
  const provider = state.freeTokens.item?.providers?.find((p) => p.id === ftSelectedId)
  if (!provider) return
  provider.id = $('#ft-id').value.trim()
  provider.name = $('#ft-name').value.trim()
  provider.region = $('#ft-region').value
  provider.claimMode = $('#ft-claim-mode').value
  provider.protocol = $('#ft-protocol').value
  provider.sortOrder = Number($('#ft-sort').value || 0)
  provider.enabled = $('#ft-enabled').checked
  provider.directInCn = $('#ft-direct').checked
  provider.baseUrl = $('#ft-base-url').value.trim()
  const optional = {
    website: $('#ft-website').value.trim(),
    loginUrl: $('#ft-login-url').value.trim(),
    claimUrl: $('#ft-claim-url').value.trim(),
    defaultModel: $('#ft-default-model').value.trim(),
    minAppVersion: $('#ft-min-version').value.trim(),
    notes: $('#ft-notes').value.trim(),
  }
  for (const [key, value] of Object.entries(optional)) {
    if (value) provider[key] = value
    else delete provider[key]
  }
  provider.models = $('#ft-models')
    .value.split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean)
  provider.freeTier = $('#ft-free-tier').value.trim()
  provider.steps = $('#ft-steps')
    .value.split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean)
  provider.tags = $('#ft-tags')
    .value.split(/[,，]/)
    .map((v) => v.trim())
    .filter(Boolean)
  const limits = {}
  for (const key of ['rpm', 'rpd', 'tpm', 'tpd']) {
    const raw = $(`#ft-${key}`).value.trim()
    if (raw !== '' && Number.isFinite(Number(raw))) limits[key] = Number(raw)
  }
  if (Object.keys(limits).length) provider.limits = limits
  else delete provider.limits
}

function fillFreeTokenForm() {
  const provider = state.freeTokens.item?.providers?.find((p) => p.id === ftSelectedId)
  const form = $('#ft-form')
  if (!provider) {
    form.classList.add('hidden')
    $('#ft-form-title').textContent = '选择一个提供方'
    return
  }
  form.classList.remove('hidden')
  $('#ft-form-title').textContent = `编辑：${provider.name || provider.id}`
  $('#ft-id').value = provider.id ?? ''
  $('#ft-name').value = provider.name ?? ''
  $('#ft-region').value = provider.region ?? 'cn'
  $('#ft-claim-mode').value = provider.claimMode ?? 'manual-key'
  $('#ft-protocol').value = provider.protocol ?? 'openai-compatible'
  $('#ft-sort').value = String(provider.sortOrder ?? 0)
  $('#ft-enabled').checked = provider.enabled !== false
  $('#ft-direct').checked = provider.directInCn !== false
  $('#ft-base-url').value = provider.baseUrl ?? ''
  $('#ft-website').value = provider.website ?? ''
  $('#ft-login-url').value = provider.loginUrl ?? ''
  $('#ft-claim-url').value = provider.claimUrl ?? ''
  $('#ft-models').value = (provider.models ?? []).join('\n')
  $('#ft-default-model').value = provider.defaultModel ?? ''
  $('#ft-min-version').value = provider.minAppVersion ?? ''
  $('#ft-tags').value = (provider.tags ?? []).join(',')
  $('#ft-free-tier').value = provider.freeTier ?? ''
  $('#ft-steps').value = (provider.steps ?? []).join('\n')
  $('#ft-notes').value = provider.notes ?? ''
  const limits = provider.limits ?? {}
  for (const key of ['rpm', 'rpd', 'tpm', 'tpd']) $(`#ft-${key}`).value = limits[key] ?? ''
}

function renderFreeTokenList() {
  const providers = [...(state.freeTokens.item?.providers ?? [])].sort(
    (a, b) =>
      (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) ||
      String(a.id).localeCompare(String(b.id)),
  )
  $('#ft-list').replaceChildren(
    ...providers.map((p) =>
      h(
        'button',
        {
          class: `ft-item${p.id === ftSelectedId ? ' active' : ''}`,
          type: 'button',
          title: p.id,
          onclick: () => selectFreeTokenProvider(p.id),
        },
        h('span', { class: 'ft-item-name' }, p.name || p.id),
        h(
          'span',
          { class: 'ft-item-meta' },
          `${p.region === 'cn' ? '国内' : p.region === 'intl' ? '海外' : '都可'} · ${p.enabled ? '启用' : '停用'} · ${(p.models ?? []).length} 模型`,
        ),
      ),
    ),
  )
}

function selectFreeTokenProvider(id) {
  readFreeTokenForm()
  ftSelectedId = id
  renderFreeTokenList()
  fillFreeTokenForm()
}

function fillFreeTokenMeta() {
  const item = state.freeTokens.item
  const meta = $('#ft-meta')
  if (!item) {
    meta.textContent = ''
    return
  }
  const saved = item.updatedAt && new Date(item.updatedAt).getTime() > 0
  meta.textContent = saved
    ? `最近保存：${fmtTime(item.updatedAt)}${item.updatedBy ? `（${item.updatedBy}）` : ''}`
    : '当前为默认目录（尚未保存过）'
}

function applyFreeTokenDraft(item, keepSelection = true) {
  state.freeTokens.item = cloneJson(item)
  $('#ft-title').value = state.freeTokens.item.title ?? ''
  $('#ft-intro').value = state.freeTokens.item.intro ?? ''
  $('#ft-announcement').value = state.freeTokens.item.announcement ?? ''
  const providers = state.freeTokens.item.providers ?? []
  if (!keepSelection || !providers.some((p) => p.id === ftSelectedId)) {
    ftSelectedId = providers[0]?.id ?? null
  }
  fillFreeTokenMeta()
  renderFreeTokenList()
  fillFreeTokenForm()
}

async function loadFreeTokens() {
  if (state.freeTokens.loading) return
  state.freeTokens.loading = true
  try {
    const data = await api('/api/admin/free-tokens/catalog')
    applyFreeTokenDraft(data.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    state.freeTokens.loading = false
  }
}

function addFreeTokenProvider() {
  if (!state.freeTokens.item) return
  readFreeTokenForm()
  const providers = state.freeTokens.item.providers
  let id = 'new-provider'
  let n = 1
  while (providers.some((p) => p.id === id)) id = `new-provider-${++n}`
  providers.push({
    id,
    name: '新提供方',
    region: 'cn',
    directInCn: true,
    claimMode: 'manual-key',
    protocol: 'openai-compatible',
    baseUrl: 'https://',
    models: [],
    freeTier: '',
    steps: [],
    enabled: true,
    sortOrder: 100,
  })
  ftSelectedId = id
  renderFreeTokenList()
  fillFreeTokenForm()
  $('#ft-id').focus()
}

function deleteFreeTokenProvider() {
  if (!state.freeTokens.item || !ftSelectedId) return
  const provider = state.freeTokens.item.providers.find((p) => p.id === ftSelectedId)
  if (!provider) return
  if (
    !window.confirm(
      `确定从目录中删除提供方「${provider.name || provider.id}」？\n需点右上角「保存全部」后才会生效。`,
    )
  ) {
    return
  }
  state.freeTokens.item.providers = state.freeTokens.item.providers.filter(
    (p) => p.id !== ftSelectedId,
  )
  ftSelectedId = state.freeTokens.item.providers[0]?.id ?? null
  renderFreeTokenList()
  fillFreeTokenForm()
  toast('已从草稿移除，记得保存全部')
}

async function saveFreeTokens() {
  if (!state.freeTokens.item) return
  readFreeTokenForm()
  const draft = state.freeTokens.item
  draft.title = $('#ft-title').value.trim()
  draft.intro = $('#ft-intro').value.trim()
  draft.announcement = $('#ft-announcement').value.trim()
  const providers = (draft.providers ?? []).map((p) => {
    const out = { ...p }
    for (const key of [
      'website',
      'loginUrl',
      'claimUrl',
      'defaultModel',
      'notes',
      'minAppVersion',
    ]) {
      if (!out[key]) delete out[key]
    }
    if (!out.tags || out.tags.length === 0) delete out.tags
    if (!out.limits || Object.keys(out.limits).length === 0) delete out.limits
    out.models = out.models ?? []
    out.steps = out.steps ?? []
    out.freeTier = out.freeTier ?? ''
    return out
  })
  const payload = {
    title: draft.title ?? '',
    intro: draft.intro ?? '',
    announcement: draft.announcement ?? '',
    providers,
  }
  const enabledCount = providers.filter((p) => p.enabled).length
  if (
    !window.confirm(
      `将保存免费 Token 目录：${providers.length} 个提供方（${enabledCount} 个启用）。\n保存后用户端会在下次刷新目录时看到，无需发版。\n\n确定保存？`,
    )
  ) {
    return
  }
  const button = $('#ft-save-btn')
  button.disabled = true
  try {
    const data = await api('/api/admin/free-tokens/catalog', { method: 'PUT', body: payload })
    applyFreeTokenDraft(data.item)
    toast('免费 Token 目录已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function loadFeatures() {
  try {
    const data = await api('/api/admin/feature-settings')
    state.features.item = data.item
    state.features.cosConfigured = data.cosConfigured === true
    $('#feat-cloud-files-enabled').checked = data.item.cloudFilesEnabled !== false
    $('#feat-free-mb').value = String(Math.round(data.item.freeStorageBytes / 1048576))
    $('#feat-upload-mb').value = String(Math.round(data.item.uploadMaxBytes / 1048576))
    $('#feat-cos-state').textContent = data.cosConfigured
      ? '云存储（腾讯云 COS）已配置：文件保存在私有桶，数据库只记录对象地址。'
      : '云存储（腾讯云 COS）尚未配置：需要在服务端环境变量里设置 COS_REGION / COS_BUCKET / COS_SECRET_ID / COS_SECRET_KEY 后才能上传。'
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveFeatures() {
  const freeMb = Number($('#feat-free-mb').value)
  const uploadMb = Number($('#feat-upload-mb').value)
  if (!Number.isFinite(freeMb) || freeMb < 0 || !Number.isFinite(uploadMb) || uploadMb <= 0) {
    toast('请输入合法的容量与上限（MB）', true)
    return
  }
  if (uploadMb > freeMb && freeMb > 0) {
    toast('单次上传上限不能大于免费容量', true)
    return
  }
  if (
    !window.confirm(
      `确定保存？免费容量 ${freeMb} MB / 单次上传上限 ${uploadMb} MB，保存后立即生效。`,
    )
  ) {
    return
  }
  const button = $('#feat-save-btn')
  button.disabled = true
  try {
    const data = await api('/api/admin/feature-settings', {
      method: 'PUT',
      body: {
        freeStorageBytes: Math.round(freeMb * 1048576),
        uploadMaxBytes: Math.round(uploadMb * 1048576),
        cloudFilesEnabled: $('#feat-cloud-files-enabled').checked,
      },
    })
    state.features.item = data.item
    toast('功能管理设置已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

const LOCAL_MODEL_KINDS = [
  { key: 'llm', label: '语言模型' },
  { key: 'decision', label: '决策模型' },
  { key: 'voice', label: '语音模型' },
  { key: 'image', label: '生图模型' },
]
const LOCAL_MODEL_URL_FIELDS = [
  ['cn1', '国内地址1'],
  ['cn2', '国内地址2'],
  ['intl1', '国际地址1'],
  ['intl2', '国际地址2'],
]

function localModelCounts(item) {
  return `${(item.llm ?? []).length} 语言 · ${(item.decision ?? []).length} 决策 · ${(item.voice ?? []).length} 语音 · ${(item.image ?? []).length} 生图`
}

function lmField(labelText, value, numeric) {
  const wrap = document.createElement('label')
  wrap.className = 'lm-field'
  const span = document.createElement('span')
  span.textContent = labelText
  const input = document.createElement('input')
  input.type = numeric ? 'number' : 'text'
  if (numeric) input.step = '0.01'
  input.value = value === undefined || value === null ? '' : String(value)
  wrap.append(span, input)
  return { wrap, input }
}

function renderLocalModelsEditor(item) {
  const root = $('#local-models-editor')
  root.innerHTML = ''
  for (const kind of LOCAL_MODEL_KINDS) {
    const list = item[kind.key] ?? []
    const card = document.createElement('div')
    card.className = 'card form-card lm-card'
    const head = document.createElement('div')
    head.className = 'panel-head'
    const h3 = document.createElement('h3')
    h3.textContent = `${kind.label}（${list.length}）`
    head.append(h3)
    if (kind.key === 'llm' || kind.key === 'decision') {
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'btn secondary small'
      add.textContent = '添加模型'
      add.addEventListener('click', () => {
        const suffix = Date.now().toString(36)
        item[kind.key].push({
          id: `custom-${suffix}`,
          kind: 'llm',
          paramsB: 0,
          quantization: 'GGUF',
          contextTokens: 8192,
          toolCalling: false,
          name: '新模型',
          sizeGB: 0,
          description: '',
          cn1: '',
          cn2: '',
          intl1: '',
          intl2: '',
        })
        renderLocalModelsEditor(item)
      })
      head.append(add)
    }
    card.append(head)

    if (list.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'muted small-note'
      empty.textContent = '暂无模型'
      card.append(empty)
    }

    list.forEach((entry, index) => {
      const row = document.createElement('div')
      row.className = 'lm-model'
      const title = document.createElement('div')
      title.className = 'lm-model-head'
      const idLabel = document.createElement('code')
      idLabel.textContent = entry.id ?? ''
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'btn secondary small'
      del.textContent = '删除'
      del.addEventListener('click', () => {
        if (!window.confirm(`删除模型 ${entry.name || entry.id}？`)) return
        item[kind.key].splice(index, 1)
        renderLocalModelsEditor(item)
      })
      title.append(idLabel, del)
      row.append(title)

      const grid = document.createElement('div')
      grid.className = 'lm-grid'
      const name = lmField('名称', entry.name)
      name.input.addEventListener('input', () => {
        entry.name = name.input.value
      })
      const size = lmField('大小（GB）', entry.sizeGB, true)
      size.input.addEventListener('input', () => {
        entry.sizeGB = Number(size.input.value) || 0
      })
      const desc = lmField('说明', entry.description)
      desc.input.addEventListener('input', () => {
        entry.description = desc.input.value
      })
      grid.append(name.wrap, size.wrap, desc.wrap)
      row.append(grid)

      if (kind.key === 'image') {
        for (const file of entry.files ?? []) {
          const fileBox = document.createElement('div')
          fileBox.className = 'lm-file'
          const fileTitle = document.createElement('div')
          fileTitle.className = 'muted small-note'
          fileTitle.textContent = `${file.path} · ${file.role} · ${Math.round(file.sizeBytes / 1048576)} MB`
          fileBox.append(fileTitle)
          const fileGrid = document.createElement('div')
          fileGrid.className = 'lm-grid'
          for (const [key, label] of LOCAL_MODEL_URL_FIELDS) {
            const field = lmField(label, file[key])
            field.input.addEventListener('input', () => {
              file[key] = field.input.value.trim()
            })
            fileGrid.append(field.wrap)
          }
          fileBox.append(fileGrid)
          row.append(fileBox)
        }
      } else {
        const urlGrid = document.createElement('div')
        urlGrid.className = 'lm-grid lm-grid-urls'
        for (const [key, label] of LOCAL_MODEL_URL_FIELDS) {
          const field = lmField(label, entry[key])
          field.input.addEventListener('input', () => {
            entry[key] = field.input.value.trim()
          })
          urlGrid.append(field.wrap)
        }
        row.append(urlGrid)
      }
      card.append(row)
    })
    root.append(card)
  }

  const runtimeCard = document.createElement('div')
  runtimeCard.className = 'card form-card lm-card'
  const runtimeHead = document.createElement('div')
  runtimeHead.className = 'panel-head'
  const runtimeTitle = document.createElement('h3')
  runtimeTitle.textContent = '运行时包配置（JSON）'
  runtimeHead.append(runtimeTitle)
  runtimeCard.append(runtimeHead)
  const runtimeNote = document.createElement('p')
  runtimeNote.className = 'muted small-note'
  runtimeNote.textContent =
    '管理 NVIDIA CUDA 运行库及各平台运行时包的下载地址、SHA-256、大小和架构范围（minSm/maxSm）；保存后客户端下次更新模型列表时生效。'
  runtimeCard.append(runtimeNote)
  const runtimeArea = document.createElement('textarea')
  runtimeArea.id = 'local-models-runtimes-json'
  runtimeArea.className = 'lm-runtimes-json'
  runtimeArea.rows = 18
  runtimeArea.spellcheck = false
  runtimeArea.value = JSON.stringify(item.runtimes ?? {}, null, 2)
  runtimeArea.addEventListener('input', () => {
    try {
      item.runtimes = JSON.parse(runtimeArea.value)
    } catch {
      // keep the last valid value; save reports invalid JSON
    }
  })
  runtimeCard.append(runtimeArea)
  root.append(runtimeCard)
}

async function loadLocalModels() {
  try {
    const data = await api('/api/admin/local-models/catalog')
    const { updatedAt, updatedBy, _id, ...catalog } = data.item
    void updatedAt
    void updatedBy
    void _id
    state.localModels.item = {
      llm: catalog.llm ?? [],
      decision: catalog.decision ?? [],
      voice: catalog.voice ?? [],
      image: catalog.image ?? [],
      runtimes: catalog.runtimes ?? {},
    }
    $('#local-models-meta').textContent =
      `${localModelCounts(state.localModels.item)} · 更新于 ${data.item.updatedAt}`
    renderLocalModelsEditor(state.localModels.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveLocalModels() {
  if (!state.localModels.item) return
  if (!window.confirm('确定保存并发布？客户端下次「模型列表更新」时生效。')) return
  const runtimeArea = $('#local-models-runtimes-json')
  let runtimes = state.localModels.item.runtimes
  if (runtimeArea) {
    try {
      runtimes = JSON.parse(runtimeArea.value)
    } catch {
      toast('运行时包配置不是合法 JSON', true)
      return
    }
  }
  const button = $('#local-models-save-btn')
  button.disabled = true
  try {
    const body = { ...state.localModels.item, runtimes }
    const data = await api('/api/admin/local-models/catalog', { method: 'PUT', body })
    const { updatedAt, updatedBy, _id, ...catalog } = data.item
    void updatedAt
    void updatedBy
    void _id
    state.localModels.item = {
      llm: catalog.llm ?? [],
      decision: catalog.decision ?? [],
      voice: catalog.voice ?? [],
      image: catalog.image ?? [],
      runtimes: catalog.runtimes ?? {},
    }
    $('#local-models-meta').textContent =
      `${localModelCounts(state.localModels.item)} · 更新于 ${data.item.updatedAt}`
    renderLocalModelsEditor(state.localModels.item)
    toast('本地模型列表已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

// ---------- 主页管理 ----------

function renderHomeEditor(kind) {
  const root = $(kind === 'downloads' ? '#home-downloads-editor' : '#home-videos-editor')
  root.innerHTML = ''
  const list = state.home[kind]
  if (list.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted small-note'
    empty.textContent = kind === 'downloads' ? '暂无下载项' : '暂无视频'
    root.append(empty)
    return
  }
  list.forEach((entry, index) => {
    const row = document.createElement('div')
    row.className = 'hm-row'
    const grid = document.createElement('div')
    grid.className = 'hm-grid'
    const name = document.createElement('label')
    name.className = 'hm-field'
    name.textContent = '名称'
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.value = entry.name
    nameInput.placeholder = kind === 'downloads' ? '例如 Windows 版' : '例如 使用简介'
    nameInput.addEventListener('input', () => {
      entry.name = nameInput.value
    })
    name.append(nameInput)
    const url = document.createElement('label')
    url.className = 'hm-field'
    url.textContent = kind === 'downloads' ? '下载地址' : 'Bilibili 视频链接 / BV 号'
    const urlInput = document.createElement('input')
    urlInput.type = 'text'
    urlInput.value = entry.url
    urlInput.placeholder =
      kind === 'downloads' ? 'https://...' : 'https://www.bilibili.com/video/BV...'
    urlInput.addEventListener('input', () => {
      entry.url = urlInput.value
    })
    url.append(urlInput)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'btn secondary small'
    del.textContent = '删除'
    del.addEventListener('click', () => {
      if (
        !window.confirm(
          `删除${kind === 'downloads' ? '下载项' : '视频'}「${entry.name || '未命名'}」？`,
        )
      )
        return
      list.splice(index, 1)
      renderHomeEditor(kind)
    })
    grid.append(name, url, del)
    row.append(grid)
    root.append(row)
  })
}

function renderHomeEditors() {
  renderHomeEditor('downloads')
  renderHomeEditor('videos')
}

function setHomeMeta(item) {
  $('#home-meta').textContent = item && item.updatedAt ? `更新于 ${item.updatedAt}` : ''
}

function syncHomeCopyInputs() {
  const label = $('#home-version-label')
  const note = $('#home-version-note')
  if (label) label.value = state.home.versionLabel ?? ''
  if (note) note.value = state.home.versionNote ?? ''
}

function addHomeItem(kind) {
  state.home[kind].push({ id: '', name: '', url: '' })
  renderHomeEditor(kind)
}

async function loadHomeContent() {
  try {
    const data = await api('/api/admin/home-content')
    state.home = {
      versionLabel: data.item.versionLabel ?? '当前版本\nv{version}',
      versionNote:
        data.item.versionNote ??
        '登录或注册账号后可在应用内使用云端服务；桌面端也可完全离线使用本地文件。',
      downloads: data.item.downloads ?? [],
      videos: data.item.videos ?? [],
    }
    syncHomeCopyInputs()
    renderHomeEditors()
    setHomeMeta(data.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveHomeContent() {
  for (const [kind, label] of [
    ['downloads', '版本与下载'],
    ['videos', '视频'],
  ]) {
    for (const [i, entry] of state.home[kind].entries()) {
      if (!entry.name.trim() || !entry.url.trim()) {
        toast(`${label}第 ${i + 1} 项的名称和地址都不能为空`, true)
        return
      }
    }
  }
  const button = $('#home-save-btn')
  button.disabled = true
  try {
    const data = await api('/api/admin/home-content', {
      method: 'PUT',
      body: {
        versionLabel: state.home.versionLabel.trim(),
        versionNote: state.home.versionNote.trim(),
        downloads: state.home.downloads.map(({ name, url }) => ({ name, url })),
        videos: state.home.videos.map(({ name, url }) => ({ name, url })),
      },
    })
    state.home = {
      versionLabel: data.item.versionLabel ?? '',
      versionNote: data.item.versionNote ?? '',
      downloads: data.item.downloads ?? [],
      videos: data.item.videos ?? [],
    }
    syncHomeCopyInputs()
    renderHomeEditors()
    setHomeMeta(data.item)
    toast('主页内容已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

// ---------- 自动运行 ----------

const AUTO_JOB_ID = 'free-tokens-refresh'

function fmtAutoTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const AUTO_PROVIDER_STATUS = {
  updated: '已更新',
  unchanged: '无变化',
  skipped: '跳过',
  failed: '失败',
}

function renderAutomationRuns() {
  const root = $('#auto-runs')
  root.innerHTML = ''
  const runs = state.automation.runs || []
  if (runs.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted small-note'
    empty.textContent = '还没有运行记录'
    root.append(empty)
    return
  }
  const head = document.createElement('h4')
  head.textContent = `最近运行（${runs.length}）`
  root.append(head)
  for (const run of runs) {
    const box = document.createElement('div')
    box.className = 'auto-run'
    const line = document.createElement('div')
    line.className = 'auto-run-head'
    const time = document.createElement('span')
    time.className = 'muted small-note'
    time.textContent = `${fmtAutoTime(run.startedAt)} · ${run.trigger === 'schedule' ? '定时' : '手动'}`
    const status = document.createElement('span')
    status.className = `badge ${run.status === 'ok' ? 'ok' : 'danger'}`
    status.textContent = run.status === 'ok' ? '成功' : '失败'
    line.append(time, status)
    box.append(line)
    const msg = document.createElement('p')
    msg.className = 'auto-run-msg'
    msg.textContent = run.message || '—'
    box.append(msg)
    for (const provider of run.providers || []) {
      const row = document.createElement('div')
      row.className = 'auto-provider'
      const name = document.createElement('span')
      name.className = 'auto-provider-name'
      name.textContent = provider.name || provider.id
      const st = document.createElement('span')
      st.className =
        `badge ${provider.status === 'updated' ? 'ok' : provider.status === 'failed' ? 'danger' : ''}`.trim()
      st.textContent = AUTO_PROVIDER_STATUS[provider.status] || provider.status
      row.append(name, st)
      if (provider.status === 'updated') {
        const diff = document.createElement('div')
        diff.className = 'auto-models'
        diff.textContent = `旧：${(provider.before || []).join(', ') || '（空）'} → 新：${(provider.after || []).join(', ') || '（空）'}`
        row.append(diff)
      }
      if (provider.reason) {
        const reason = document.createElement('div')
        reason.className = 'auto-reason muted small-note'
        reason.textContent = provider.reason
        row.append(reason)
      }
      box.append(row)
    }
    root.append(box)
  }
}

function applyAutomationStatus(data) {
  state.automation.llm = data.llm || null
  state.automation.jobs = data.jobs || []
  state.automation.runs = data.runs || []
  const llm = state.automation.llm
  if (llm) {
    $('#auto-llm-base').value = llm.baseUrl || ''
    $('#auto-llm-model').value = llm.model || ''
    $('#auto-llm-state').textContent = llm.hasKey
      ? `已保存 API Key（${llm.keyHint || '已隐藏'}）`
      : '尚未保存 API Key'
    $('#auto-meta').textContent = llm.updatedAt ? `LLM 更新于 ${fmtAutoTime(llm.updatedAt)}` : ''
  }
  const job = state.automation.jobs.find((item) => item.id === AUTO_JOB_ID)
  if (job) {
    $('#auto-job-enabled').checked = job.enabled === true
    $('#auto-job-time').value = job.time || '03:00'
    $('#auto-job-days').value = String(job.intervalDays || 1)
    const parts = []
    if (job.running) parts.push('正在运行中…')
    if (job.nextRunAt) parts.push(`下次运行：${fmtAutoTime(job.nextRunAt)}`)
    if (job.lastRunAt) {
      const statusText =
        job.lastStatus === 'ok' ? '成功' : job.lastStatus === 'error' ? '失败' : '—'
      parts.push(
        `上次运行：${fmtAutoTime(job.lastRunAt)}（${statusText}${job.lastMessage ? `：${job.lastMessage}` : ''}）`,
      )
    }
    parts.push(job.enabled ? '定时运行已启用' : '定时运行未启用')
    $('#auto-job-state').textContent = parts.join(' · ')
  }
  renderAutomationRuns()
}

async function loadAutomation() {
  try {
    const data = await api('/api/admin/automation')
    applyAutomationStatus(data)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveAutomationLlm() {
  const baseUrl = $('#auto-llm-base').value.trim()
  const model = $('#auto-llm-model').value.trim()
  if (!baseUrl || !model) {
    toast('请填写 Base URL 和模型', true)
    return
  }
  const body = { baseUrl, model }
  const key = $('#auto-llm-key').value.trim()
  if (key) body.apiKey = key
  if ($('#auto-llm-clear').checked) body.clearApiKey = true
  const button = $('#auto-llm-save-btn')
  button.disabled = true
  try {
    const data = await api('/api/admin/automation/llm', { method: 'PUT', body })
    $('#auto-llm-key').value = ''
    $('#auto-llm-clear').checked = false
    if (data.llm) state.automation.llm = data.llm
    await loadAutomation()
    toast('LLM 设置已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function testAutomationLlm() {
  const button = $('#auto-llm-test-btn')
  button.disabled = true
  button.textContent = '测试中…'
  try {
    const data = await api('/api/admin/automation/llm/test', { method: 'POST' })
    toast(data.message || (data.ok ? '连接成功' : '连接失败'), data.ok !== true)
    $('#auto-llm-state').textContent = data.message || ''
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
    button.textContent = '测试连接'
  }
}

async function saveAutomationJob() {
  const time = $('#auto-job-time').value.trim()
  const intervalDays = Number($('#auto-job-days').value)
  if (!/^\d{2}:\d{2}$/.test(time)) {
    toast('请选择每天运行时间', true)
    return
  }
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 30) {
    toast('间隔天数需为 1~30 的整数', true)
    return
  }
  const button = $('#auto-job-save-btn')
  button.disabled = true
  try {
    const data = await api(`/api/admin/automation/jobs/${AUTO_JOB_ID}`, {
      method: 'PUT',
      body: { enabled: $('#auto-job-enabled').checked, time, intervalDays },
    })
    applyAutomationStatus(data)
    toast('自动运行设置已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function runAutomationNow() {
  const button = $('#auto-run-now-btn')
  const oldText = button.textContent
  button.disabled = true
  button.textContent = '运行中…'
  $('#auto-job-state').textContent = '正在抓取网页并调用 MiMo 判断，请稍候…'
  try {
    const data = await api(`/api/admin/automation/jobs/${AUTO_JOB_ID}/run`, { method: 'POST' })
    toast(
      data.ok ? `运行完成：${data.run.message}` : `运行失败：${data.run.message}`,
      data.ok !== true,
    )
    await loadAutomation()
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
    await loadAutomation()
  } finally {
    button.disabled = false
    button.textContent = oldText
  }
}

// ---------- API 模型管理 ----------

const APIM_WEEKDAYS = [
  { day: 1, label: '周一' },
  { day: 2, label: '周二' },
  { day: 3, label: '周三' },
  { day: 4, label: '周四' },
  { day: 5, label: '周五' },
  { day: 6, label: '周六' },
  { day: 0, label: '周日' },
]

function apimField(label, control, hint) {
  return h(
    'label',
    { class: 'hm-field' },
    label,
    control,
    hint ? h('span', { class: 'muted small-note' }, hint) : null,
  )
}

function apimInput(value, oninput, attrs = {}) {
  return h('input', {
    type: 'text',
    value: value ?? '',
    ...attrs,
    oninput: (event) => oninput(event.target.value),
  })
}

function apimNumber(value, oninput, attrs = {}) {
  return h('input', {
    type: 'number',
    value: value === undefined || value === null ? '' : String(value),
    ...attrs,
    oninput: (event) => oninput(event.target.value),
  })
}

function renderApiLlmModels() {
  const root = $('#apim-llm-editor')
  root.replaceChildren()
  const item = state.apiModels.item
  if (!item) return
  const providers = item.providers
  if (item.llmModels.length === 0) {
    root.append(h('p', { class: 'muted small-note' }, '暂无 LLM 模型'))
  }
  item.llmModels.forEach((model, index) => {
    const providerSelect = h(
      'select',
      {
        onchange: (event) => {
          model.provider = event.target.value
          renderApiLlmModels()
        },
      },
      ...providers.map((p) =>
        h(
          'option',
          { value: p.id, ...(p.id === model.provider ? { selected: true } : {}) },
          `${p.label} (${p.id})`,
        ),
      ),
    )
    const providerMeta = providers.find((p) => p.id === model.provider)
    const pricing = model.pricing
    const priceField = (tier, key, label) =>
      apimField(
        label,
        apimNumber(
          pricing[tier][key],
          (value) => {
            pricing[tier][key] = Number(value)
          },
          { min: '0', step: '0.01', class: 'apim-price' },
        ),
      )
    const row = h(
      'div',
      { class: 'apim-model-row' },
      h(
        'div',
        { class: 'apim-model-head' },
        h('strong', {}, model.displayName || model.id || `LLM ${index + 1}`),
        btn('测试', 'secondary small', () => void testApiLlmModel(model)),
        btn('填入 DeepSeek 价', 'secondary small', () => {
          const preset = /flash/i.test(model.upstreamModel || '')
            ? item.presets['deepseek-flash']
            : item.presets['deepseek-v4-pro']
          model.pricing = JSON.parse(JSON.stringify(preset))
          renderApiLlmModels()
        }),
        btn('删除', 'danger small', () => {
          if (!window.confirm(`删除 LLM 模型「${model.displayName || model.id}」？`)) return
          item.llmModels.splice(index, 1)
          renderApiLlmModels()
        }),
      ),
      h(
        'div',
        { class: 'hm-grid' },
        apimField(
          '显示名称',
          apimInput(model.displayName, (v) => {
            model.displayName = v
          }),
        ),
        apimField(
          '模型标识（slug）',
          apimInput(
            model.id,
            (v) => {
              model.id = v
            },
            { placeholder: '小写字母/数字/-/_' },
          ),
        ),
        apimField('目标提供方', providerSelect),
      ),
      h(
        'div',
        { class: 'hm-grid' },
        apimField(
          '上游模型 ID',
          apimInput(
            model.upstreamModel,
            (v) => {
              model.upstreamModel = v
            },
            { placeholder: providerMeta?.defaultModel || '例如 deepseek-flash' },
          ),
        ),
        apimField(
          '上游 Base URL（可选）',
          apimInput(
            model.baseUrl || '',
            (v) => {
              model.baseUrl = v
            },
            { placeholder: providerMeta?.baseUrl || 'custom 必填' },
          ),
        ),
        apimField(
          '模型 API Key（可选）',
          h('input', {
            type: 'password',
            value: model.apiKey || '',
            placeholder: model.hasApiKey
              ? `已保存（${model.apiKeyHint || '已隐藏'}），留空保持不变`
              : '填写对应上游 API Key',
            autocomplete: 'off',
            oninput: (event) => {
              model.apiKey = event.target.value
            },
          }),
          '仅对该模型生效；也可留空使用服务器 .env 中的 KEY',
        ),
        apimField(
          '排序',
          apimNumber(
            model.sortOrder,
            (v) => {
              model.sortOrder = Number(v) || 0
            },
            { step: '1' },
          ),
        ),
      ),
      h(
        'div',
        { class: 'apim-price-grid' },
        priceField('peak', 'cacheHit', '高峰/缓存命中'),
        priceField('peak', 'cacheMiss', '高峰/缓存未命中'),
        priceField('peak', 'output', '高峰/输出'),
        priceField('offPeak', 'cacheHit', '闲时/缓存命中'),
        priceField('offPeak', 'cacheMiss', '闲时/缓存未命中'),
        priceField('offPeak', 'output', '闲时/输出'),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          ...(model.enabled ? { checked: true } : {}),
          onchange: (event) => {
            model.enabled = event.target.checked
          },
        }),
        ' 启用（取消勾选则在项目端不可见）',
      ),
      h('div', { class: 'muted small-note' }, '单价单位：元 / 百万 tokens'),
    )
    root.append(row)
  })
}

function imageEndpointEditor(model, key, label) {
  if (!model[key] || typeof model[key] !== 'object') {
    model[key] = { url: '', headers: {}, bodyTemplate: '', resultIndex: 0, resultFormat: 'auto' }
  }
  const endpoint = model[key]
  const headersArea = h('textarea', {
    rows: '5',
    spellcheck: 'false',
    class: 'apim-template',
    placeholder: '{\n  "Authorization": "Bearer ..."\n}',
    oninput: (event) => {
      endpoint.headersJson = event.target.value
    },
  })
  headersArea.value =
    typeof endpoint.headersJson === 'string'
      ? endpoint.headersJson
      : JSON.stringify(endpoint.headers || {}, null, 2)
  const bodyArea = h('textarea', {
    rows: '6',
    spellcheck: 'false',
    class: 'apim-template',
    oninput: (event) => {
      endpoint.bodyTemplate = event.target.value
    },
  })
  bodyArea.value = endpoint.bodyTemplate || ''
  return h(
    'div',
    { class: 'apim-image-endpoint' },
    h('h4', {}, label),
    h(
      'div',
      { class: 'hm-grid' },
      apimField(
        '请求地址（POST）',
        apimInput(
          endpoint.url,
          (v) => {
            endpoint.url = v
          },
          { placeholder: 'https://...' },
        ),
      ),
      apimField(
        '返回结果索引（0、1、2… 或 -1 表示最后一个）',
        apimNumber(
          endpoint.resultIndex,
          (v) => {
            endpoint.resultIndex = Number(v)
          },
          { min: '-1', step: '1' },
        ),
      ),
      apimField(
        '返回结果格式',
        h(
          'select',
          {
            onchange: (event) => {
              endpoint.resultFormat = event.target.value
            },
          },
          ['auto', 'image', 'svg'].map((value) =>
            h(
              'option',
              { value, ...(endpoint.resultFormat === value ? { selected: 'selected' } : {}) },
              value === 'auto' ? '自动识别' : value === 'image' ? '普通图片' : 'SVG',
            ),
          ),
        ),
      ),
    ),
    apimField(
      '请求头（JSON 对象，明文）',
      headersArea,
      '键为请求头名称、值为字符串；请求上游时原样发送。',
    ),
    apimField(
      '请求体模板（JSON，支持 {{prompt}} / {{PROMPT}} / {{displayName}} / {{size}} / {{RESOLUTION}} / {{aspectRatio}} / {{RATIO}} / {{ratio_num}} / {{REF_URL_1}}… / {{WEBHOOK_URL}} / {{count}} / {{model}} / {{image}} 占位符）',
      bodyArea,
    ),
  )
}

function renderApiImageModels() {
  const root = $('#apim-image-editor')
  root.replaceChildren()
  const item = state.apiModels.item
  if (!item) return
  if (item.imageModels.length === 0) {
    root.append(h('p', { class: 'muted small-note' }, '暂无图片模型'))
  }
  item.imageModels.forEach((model, index) => {
    const row = h(
      'div',
      { class: 'apim-model-row' },
      h(
        'div',
        { class: 'apim-model-head' },
        h('strong', {}, model.displayName || model.id || `图片 ${index + 1}`),
        btn('测试文生图', 'secondary small', () => void testApiImageModel(model)),
        btn('删除', 'danger small', () => {
          if (!window.confirm(`删除图片模型「${model.displayName || model.id}」？`)) return
          item.imageModels.splice(index, 1)
          renderApiImageModels()
        }),
      ),
      h(
        'div',
        { class: 'hm-grid' },
        apimField(
          '显示名称（会出现在项目与 {{displayName}} 中）',
          apimInput(model.displayName, (v) => {
            model.displayName = v
          }),
        ),
        apimField(
          '模型标识（slug）',
          apimInput(model.id, (v) => {
            model.id = v
          }),
        ),
        apimField(
          '每次价格（元 / 张）',
          apimNumber(
            model.pricePerImage,
            (v) => {
              model.pricePerImage = Number(v) || 0
            },
            { min: '0', step: '0.01' },
          ),
        ),
        apimField(
          '排序',
          apimNumber(
            model.sortOrder,
            (v) => {
              model.sortOrder = Number(v) || 0
            },
            { step: '1' },
          ),
        ),
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            ...(model.enabled ? { checked: true } : {}),
            onchange: (event) => {
              model.enabled = event.target.checked
            },
          }),
          ' 启用（取消勾选则不启用、项目端不可见）',
        ),
      ),
      imageEndpointEditor(model, 'textToImage', '文生图（项目端未提供参考图时使用）'),
      imageEndpointEditor(model, 'imageToImage', '图生图（项目端提供参考图时使用）'),
      apimField(
        'Webhook 回调地址（可选）',
        apimInput(
          model.webhookUrl || '',
          (v) => {
            model.webhookUrl = v
          },
          { placeholder: 'https://api.easyoffice.top/api/ai/images/webhook' },
        ),
        '上游异步生图时回传结果的地址；留空自动使用本服务默认地址。自定义时请保持路径为 /api/ai/images/webhook（可包含 {callId} 占位符）；后端会自动附加 callId 查询参数并接收结果。',
      ),
    )
    root.append(row)
  })
}

function renderApiSchedule() {
  const item = state.apiModels.item
  if (!item) return
  const schedule = item.pricingSchedule
  const weekdaysRoot = $('#apim-weekdays')
  weekdaysRoot.replaceChildren()
  for (const entry of APIM_WEEKDAYS) {
    weekdaysRoot.append(
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          ...(schedule.weekdays.includes(entry.day) ? { checked: true } : {}),
          onchange: (event) => {
            if (event.target.checked) {
              if (!schedule.weekdays.includes(entry.day)) schedule.weekdays.push(entry.day)
            } else {
              schedule.weekdays = schedule.weekdays.filter((d) => d !== entry.day)
            }
          },
        }),
        ' ',
        entry.label,
      ),
    )
  }
  const windowsRoot = $('#apim-windows')
  windowsRoot.replaceChildren()
  schedule.windows.forEach((window, index) => {
    windowsRoot.append(
      h(
        'div',
        { class: 'apim-window-row' },
        h('input', {
          type: 'time',
          value: window.start,
          oninput: (event) => {
            window.start = event.target.value
          },
        }),
        h('span', {}, '—'),
        h('input', {
          type: 'time',
          value: window.end,
          oninput: (event) => {
            window.end = event.target.value
          },
        }),
        btn('删除', 'secondary small', () => {
          schedule.windows.splice(index, 1)
          renderApiSchedule()
        }),
      ),
    )
  })
  const holidays = $('#apim-holidays')
  holidays.value = (schedule.holidays || []).join('\n')
  holidays.oninput = () => {
    schedule.holidays = holidays.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^\d{4}-\d{2}-\d{2}$/.test(line))
  }
}

function applyApiModelsItem(item) {
  state.apiModels.item = item
  $('#apim-online').checked = item.online === true
  $('#apim-meta').textContent = item.updatedAt ? `更新于 ${fmtTime(item.updatedAt)}` : ''
  renderApiLlmModels()
  renderApiImageModels()
  renderApiSchedule()
}

function renderApiModels() {
  if (!state.apiModels.item) return
  applyApiModelsItem(state.apiModels.item)
}

async function loadApiModels() {
  try {
    const data = await api('/api/admin/api-models')
    applyApiModelsItem(data.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function addApiLlmModel() {
  const item = state.apiModels.item
  if (!item) return
  const providers = item.providers
  const provider =
    providers.find((p) => p.id === 'deepseek') ||
    providers.find((p) => p.protocol !== 'unsupported') ||
    providers[0]
  if (!provider) {
    toast('没有可用的上游提供方', true)
    return
  }
  const maxSort = item.llmModels.reduce((max, m) => Math.max(max, Number(m.sortOrder) || 0), 0)
  item.llmModels.push({
    id: `model-${Date.now().toString(36)}`,
    displayName: '新 LLM 模型',
    provider: provider.id,
    upstreamModel: provider.defaultModel || '',
    enabled: true,
    sortOrder: maxSort + 10,
    pricing: JSON.parse(JSON.stringify(item.presets['deepseek-v4-pro'])),
  })
  renderApiLlmModels()
}

async function testApiLlmModel(model) {
  try {
    const result = await api('/api/admin/api-models/test-llm', {
      method: 'POST',
      body: {
        id: model.id,
        provider: model.provider,
        upstreamModel: model.upstreamModel,
        ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
        ...(model.apiKey ? { apiKey: String(model.apiKey).trim() } : {}),
      },
    })
    toast(
      result.ok ? `测试成功（${result.latencyMs}ms）：${result.message}` : result.message,
      !result.ok,
    )
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function parseImageHeadersJson(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: true, headers: {} }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: '请求头必须是有效的 JSON 对象' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: '请求头必须是 JSON 对象，例如 {"Authorization":"Bearer ..."}' }
  }
  const headers = {}
  for (const [rawKey, value] of Object.entries(parsed)) {
    const key = String(rawKey).trim()
    if (!key) continue
    if (typeof value !== 'string') {
      return { ok: false, message: `请求头「${key}」的值必须是字符串` }
    }
    if (/[\r\n]/.test(value)) {
      return { ok: false, message: `请求头「${key}」的值不能包含换行` }
    }
    headers[key] = value
  }
  return { ok: true, headers }
}

function imageHeadersJsonOf(endpoint) {
  return endpoint && typeof endpoint.headersJson === 'string'
    ? endpoint.headersJson
    : JSON.stringify(endpoint?.headers || {})
}

function parseImageEndpointForSave(model, key, label) {
  const endpoint = model[key] || {}
  const parsed = parseImageHeadersJson(imageHeadersJsonOf(endpoint))
  if (!parsed.ok) return { ok: false, message: `${label}：${parsed.message}` }
  const resultIndex = Number(endpoint.resultIndex)
  if (!Number.isInteger(resultIndex) || (resultIndex < 0 && resultIndex !== -1)) {
    return { ok: false, message: `${label}：返回结果索引必须为 0、1、2… 或 -1` }
  }
  return {
    ok: true,
    value: {
      url: endpoint.url,
      headers: parsed.headers,
      bodyTemplate: endpoint.bodyTemplate,
      resultIndex,
      resultFormat: ['auto', 'image', 'svg'].includes(endpoint.resultFormat)
        ? endpoint.resultFormat
        : 'auto',
    },
  }
}

async function testApiImageModel(model) {
  const text = parseImageEndpointForSave(model, 'textToImage', '文生图')
  if (!text.ok) {
    toast(text.message, true)
    return
  }
  const image = parseImageEndpointForSave(model, 'imageToImage', '图生图')
  if (!image.ok) {
    toast(image.message, true)
    return
  }
  try {
    const result = await api('/api/admin/api-models/test-image', {
      method: 'POST',
      body: {
        id: model.id,
        displayName: model.displayName,
        enabled: model.enabled === true,
        sortOrder: Number(model.sortOrder) || 0,
        pricePerImage: Number(model.pricePerImage) || 0,
        textToImage: text.value,
        imageToImage: image.value,
        webhookUrl: model.webhookUrl || '',
      },
    })
    toast(result.message, !result.ok)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

function addApiImageModel() {
  const item = state.apiModels.item
  if (!item) return
  const maxSort = item.imageModels.reduce((max, m) => Math.max(max, Number(m.sortOrder) || 0), 0)
  item.imageModels.push({
    id: `image-${Date.now().toString(36)}`,
    displayName: '新图片模型',
    enabled: true,
    sortOrder: maxSort + 10,
    pricePerImage: 0.1,
    textToImage: {
      url: 'https://api.example.com/v1/images/generations',
      headers: {},
      bodyTemplate: JSON.stringify(
        {
          model: '{{displayName}}',
          prompt: '{{prompt}}',
          size: '{{size}}',
          n: '{{count}}',
        },
        null,
        2,
      ),
      resultIndex: 0,
      resultFormat: 'auto',
    },
    imageToImage: {
      url: 'https://api.example.com/v1/images/edits',
      headers: {},
      bodyTemplate: JSON.stringify(
        {
          model: '{{displayName}}',
          prompt: '{{prompt}}',
          image: '{{image}}',
          size: '{{size}}',
          n: '{{count}}',
        },
        null,
        2,
      ),
      resultIndex: 0,
      resultFormat: 'auto',
    },
  })
  renderApiImageModels()
}

async function adjustApiCredit() {
  const email = $('#apim-credit-email').value.trim()
  const amountYuan = Number($('#apim-credit-amount').value)
  const note = $('#apim-credit-note').value.trim()
  if (!email || !Number.isFinite(amountYuan) || amountYuan === 0) {
    toast('请填写用户邮箱和不为 0 的金额', true)
    return
  }
  if (!window.confirm(`确认给 ${email} 调账 ${amountYuan} 元？`)) return
  try {
    const requestId = `adj-ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    const data = await api('/api/admin/api-models/credit', {
      method: 'POST',
      body: { email, amountYuan, ...(note ? { note } : {}), requestId },
    })
    toast(`已调账，当前余额 ¥${(Number(data.balanceMicros) / 1_000_000).toFixed(2)}`)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveApiModels(successMessage = 'API 模型设置已保存') {
  const item = state.apiModels.item
  if (!item) return
  const imageModels = []
  for (const model of item.imageModels) {
    const text = parseImageEndpointForSave(model, 'textToImage', '文生图')
    if (!text.ok) {
      toast(`图片模型「${model.displayName || model.id}」：${text.message}`, true)
      return
    }
    const image = parseImageEndpointForSave(model, 'imageToImage', '图生图')
    if (!image.ok) {
      toast(`图片模型「${model.displayName || model.id}」：${image.message}`, true)
      return
    }
    imageModels.push({
      id: model.id,
      displayName: model.displayName,
      enabled: model.enabled === true,
      sortOrder: Number(model.sortOrder) || 0,
      pricePerImage: Number(model.pricePerImage) || 0,
      textToImage: text.value,
      imageToImage: image.value,
      webhookUrl: model.webhookUrl || '',
    })
  }
  const body = {
    online: $('#apim-online').checked,
    pricingSchedule: item.pricingSchedule,
    llmModels: item.llmModels.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      provider: model.provider,
      upstreamModel: model.upstreamModel,
      ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
      enabled: model.enabled === true,
      sortOrder: Number(model.sortOrder) || 0,
      pricing: model.pricing,
      ...(model.apiKey ? { apiKey: String(model.apiKey).trim() } : {}),
      ...(model.clearApiKey ? { clearApiKey: true } : {}),
    })),
    imageModels,
  }
  const buttons = ['#apim-save-btn', '#apim-save-llm-btn', '#apim-save-image-btn']
    .map((selector) => $(selector))
    .filter(Boolean)
  for (const button of buttons) button.disabled = true
  try {
    const data = await api('/api/admin/api-models', { method: 'PUT', body })
    applyApiModelsItem(data.item)
    toast(successMessage)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    for (const button of buttons) button.disabled = false
  }
}

// ---------- 文件床 ----------

function applyFileBedItem(item) {
  state.fileBed.item = item
  $('#fb-enabled').checked = item.enabled === true
  $('#fb-domain').value = item.domain || ''
  $('#fb-origin').value = item.origin || ''
  $('#fb-bucket').value = item.bucket || ''
  $('#fb-region').value = item.region || ''
  $('#fb-prefix').value = item.keyPrefix || ''
  $('#fb-retention').value = String(item.retentionMinutes ?? 4)
  const credentialNote = item.cosConfigured ? 'COS 凭据已配置' : 'COS 凭据未配置'
  const updated = item.updatedAt ? ` · 更新于 ${fmtTime(item.updatedAt)}` : ''
  $('#fb-meta').textContent = `${credentialNote}${updated}`
}

async function loadFileBed() {
  try {
    const data = await api('/api/admin/file-bed')
    applyFileBedItem(data.item)
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  }
}

async function saveFileBed() {
  const button = $('#fb-save-btn')
  const body = {
    enabled: $('#fb-enabled').checked,
    bucket: $('#fb-bucket').value.trim(),
    region: $('#fb-region').value.trim(),
    domain: $('#fb-domain').value.trim(),
    origin: $('#fb-origin').value.trim(),
    keyPrefix: $('#fb-prefix').value.trim(),
    retentionMinutes: Number($('#fb-retention').value),
  }
  button.disabled = true
  try {
    const data = await api('/api/admin/file-bed', { method: 'PUT', body })
    applyFileBedItem(data.item)
    toast('文件床设置已保存')
  } catch (err) {
    if (err.status !== 401) toast(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function uploadFileBedTest() {
  const input = $('#fb-test-file')
  const file = input?.files && input.files[0]
  if (!file) {
    toast('请选择一张图片', true)
    return
  }
  const button = $('#fb-test-upload-btn')
  button.disabled = true
  try {
    const headers = {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    }
    if (state.token) headers.Authorization = `Bearer ${state.token}`
    let res
    try {
      res = await fetch('/api/file-bed/upload', { method: 'POST', headers, body: file })
    } catch {
      throw new Error('网络请求失败，请检查网络或服务是否可用')
    }
    let data = null
    try {
      data = await res.json()
    } catch {
      data = null
    }
    if (!res.ok) {
      if (res.status === 401) handleUnauthorized()
      throw new Error(data?.error?.message || `上传失败（${res.status}）`)
    }
    const item = data.item
    const result = $('#fb-test-result')
    result.replaceChildren()
    result.append(
      h('div', {}, '上传成功：'),
      h('a', { href: item.url, target: '_blank', rel: 'noopener' }, item.url),
      h('img', {
        src: item.url,
        alt: '文件床测试图片',
        style: 'display:block;max-width:240px;max-height:180px;margin:8px 0;border-radius:6px',
      }),
      h('div', {}, `过期时间：${fmtTime(item.expiresAt)}`),
    )
    toast('测试图片上传成功')
  } catch (err) {
    toast(err.message, true)
    $('#fb-test-result').textContent = err.message
  } finally {
    button.disabled = false
  }
}

// ---------- 标签页 ----------

function loadTab(tab) {
  if (tab === 'overview') return loadOverview()
  if (tab === 'users') return loadUsers()
  if (tab === 'sessions') return loadSessions()
  if (tab === 'devices') return loadDevices()
  if (tab === 'ipbuckets') return loadIpBuckets()
  if (tab === 'updates') return loadUpdates()
  if (tab === 'home') return loadHomeContent()
  if (tab === 'automation') return loadAutomation()
  if (tab === 'apimodels') return loadApiModels()
  if (tab === 'filebed') return loadFileBed()
  if (tab === 'freetokens') return loadFreeTokens()
  if (tab === 'features') return loadFeatures()
  if (tab === 'localmodels') return loadLocalModels()
  if (tab === 'data') return loadDataTab()
}

function switchTab(tab) {
  state.tab = tab
  for (const button of document.querySelectorAll('.tab')) {
    button.classList.toggle('active', button.dataset.tab === tab)
  }
  for (const panel of document.querySelectorAll('.tab-panel')) {
    panel.classList.toggle('active', panel.id === `tab-${tab}`)
  }
  loadTab(tab)
}

// ---------- 事件绑定 ----------

function bindEvents() {
  $('#login-form').addEventListener('submit', submitPasswordLogin)
  // 邮箱验证码登录暂未开放（待 SES 启用后恢复 UI 与绑定）
  $('#code-login-btn')?.addEventListener('click', submitCodeLogin)
  $('#send-code-btn')?.addEventListener('click', sendLoginCode)
  $('#logout-btn').addEventListener('click', logout)

  $('#tabs').addEventListener('click', (event) => {
    const button = event.target.closest('.tab')
    if (button && button.dataset.tab) switchTab(button.dataset.tab)
  })

  $('#overview-refresh').addEventListener('click', loadOverview)

  $('#users-search').addEventListener('click', () => {
    state.users.q = $('#users-q').value.trim()
    state.users.status = $('#users-status').value
    state.users.page = 1
    loadUsers()
  })
  $('#users-q').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('#users-search').click()
  })

  $('#sessions-active').addEventListener('change', (event) => {
    state.sessions.activeOnly = event.target.checked
    state.sessions.page = 1
    loadSessions()
  })
  $('#sessions-refresh').addEventListener('click', loadSessions)

  $('#devices-search').addEventListener('click', () => {
    state.devices.scope = $('#devices-scope').value
    state.devices.q = $('#devices-q').value.trim()
    state.devices.page = 1
    loadDevices()
  })
  $('#devices-q').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('#devices-search').click()
  })
  $('#devices-scope').addEventListener('change', (event) => {
    state.devices.scope = event.target.value
    state.devices.page = 1
    loadDevices()
  })

  $('#ipbuckets-refresh').addEventListener('click', loadIpBuckets)

  $('#upd-refresh-btn').addEventListener('click', loadUpdates)
  $('#upd-save-btn').addEventListener('click', saveUpdates)
  $('#home-refresh-btn').addEventListener('click', loadHomeContent)
  $('#home-save-btn').addEventListener('click', saveHomeContent)
  $('#home-add-download-btn').addEventListener('click', () => addHomeItem('downloads'))
  $('#home-add-video-btn').addEventListener('click', () => addHomeItem('videos'))
  $('#home-version-label').addEventListener('input', (event) => {
    state.home.versionLabel = event.target.value
  })
  $('#home-version-note').addEventListener('input', (event) => {
    state.home.versionNote = event.target.value
  })
  $('#auto-refresh-btn').addEventListener('click', loadAutomation)
  $('#auto-llm-save-btn').addEventListener('click', saveAutomationLlm)
  $('#auto-llm-test-btn').addEventListener('click', testAutomationLlm)
  $('#auto-job-save-btn').addEventListener('click', saveAutomationJob)
  $('#auto-run-now-btn').addEventListener('click', runAutomationNow)
  $('#apim-refresh-btn').addEventListener('click', loadApiModels)
  $('#apim-save-btn').addEventListener('click', () => saveApiModels())
  $('#apim-save-llm-btn').addEventListener('click', () => saveApiModels('LLM 模型已保存'))
  $('#apim-save-image-btn').addEventListener('click', () => saveApiModels('图片模型已保存'))
  $('#apim-add-llm-btn').addEventListener('click', addApiLlmModel)
  $('#apim-credit-btn').addEventListener('click', adjustApiCredit)
  $('#apim-add-image-btn').addEventListener('click', addApiImageModel)
  $('#fb-refresh-btn').addEventListener('click', loadFileBed)
  $('#fb-save-btn').addEventListener('click', saveFileBed)
  $('#fb-test-upload-btn').addEventListener('click', uploadFileBedTest)
  $('#apim-add-window-btn').addEventListener('click', () => {
    const item = state.apiModels.item
    if (!item) return
    item.pricingSchedule.windows.push({ start: '09:00', end: '12:00' })
    renderApiSchedule()
  })
  $('#upd-preview-btn').addEventListener('click', previewUpdates)
  $('#upd-form').addEventListener('submit', (event) => {
    event.preventDefault()
    saveUpdates()
  })
  $('#upd-push-enabled').addEventListener('change', syncUpdatesVisibility)
  $('#upd-force-enabled').addEventListener('change', syncUpdatesVisibility)

  $('#feat-refresh-btn').addEventListener('click', loadFeatures)
  $('#local-models-refresh-btn').addEventListener('click', loadLocalModels)
  $('#local-models-save-btn').addEventListener('click', saveLocalModels)
  $('#feat-save-btn').addEventListener('click', saveFeatures)

  $('#ft-refresh-btn').addEventListener('click', loadFreeTokens)
  $('#ft-save-btn').addEventListener('click', saveFreeTokens)
  $('#ft-add-btn').addEventListener('click', addFreeTokenProvider)
  $('#ft-delete-btn').addEventListener('click', deleteFreeTokenProvider)

  $('#data-refresh-btn').addEventListener('click', () => {
    loadDataCollections()
    if (state.data.collection) loadDataCollection()
  })
  $('#data-search').addEventListener('click', () => {
    state.data.q = $('#data-q').value.trim()
    state.data.page = 1
    loadDataCollection()
  })
  $('#data-q').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') $('#data-search').click()
  })
  $('#data-new-btn').addEventListener('click', openNewDataEditor)
  $('#data-save-btn').addEventListener('click', saveDataDoc)
  $('#data-delete-btn').addEventListener('click', deleteDataDoc)
  $('#data-close-btn').addEventListener('click', closeDataEditor)
}

async function boot() {
  bindEvents()
  if (!state.token) {
    showLogin('')
    return
  }
  try {
    const me = await api('/api/me')
    if (!me.user?.isAdmin) {
      state.token = ''
      localStorage.removeItem(TOKEN_KEY)
      showLogin('该账号不是管理员，无法访问后台')
      return
    }
    showApp(me.user.email)
  } catch (err) {
    if (err.status !== 401) showLogin(err.message)
  }
}

boot()
