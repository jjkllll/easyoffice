const TOKEN_KEY = 'eo_user_token'
const $ = (sel) => document.querySelector(sel)
let mode = 'login'

function showMessage(text, error = false) {
  const el = $('#message')
  el.textContent = text
  el.classList.remove('hidden')
  el.classList.toggle('error', error)
}

function setMode(next) {
  mode = next
  $('#tab-login').classList.toggle('active', next === 'login')
  $('#tab-login').setAttribute('aria-selected', String(next === 'login'))
  $('#tab-register').classList.toggle('active', next === 'register')
  $('#tab-register').setAttribute('aria-selected', String(next === 'register'))
  $('#confirm-row').classList.toggle('hidden', next !== 'register')
  $('#submit-btn').textContent = next === 'register' ? '注册并登录' : '登录'
  $('#password').autocomplete = next === 'register' ? 'new-password' : 'current-password'
  $('#message').classList.add('hidden')
}

async function api(path, init = {}) {
  const headers = { 'content-type': 'application/json', ...(init.headers || {}) }
  const token = localStorage.getItem(TOKEN_KEY)
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(path, { ...init, headers })
  let data = {}
  try {
    data = await res.json()
  } catch {}
  if (!res.ok) {
    const message = data?.error?.message || `请求失败（HTTP ${res.status}）`
    const err = new Error(message)
    err.status = res.status
    throw err
  }
  return data
}

function fmtTime(value) {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN')
}

function showAccount(user) {
  $('#auth-view').classList.add('hidden')
  $('#account-view').classList.remove('hidden')
  $('#acc-email').textContent = user?.email || '—'
  $('#acc-seq').textContent = user?.seq !== undefined ? String(user.seq) : '—'
  $('#acc-created').textContent = fmtTime(user?.createdAt)
  $('#acc-count').textContent = String(user?.loginCount ?? 0)
}

function showAuth() {
  $('#account-view').classList.add('hidden')
  $('#auth-view').classList.remove('hidden')
}

async function refresh() {
  if (!localStorage.getItem(TOKEN_KEY)) {
    showAuth()
    return
  }
  try {
    const me = await api('/api/me')
    showAccount(me.user)
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem(TOKEN_KEY)
      showAuth()
    } else {
      showAuth()
      showMessage(`读取登录状态失败：${err.message}`, true)
    }
  }
}

async function submit(event) {
  event.preventDefault()
  const email = $('#email').value.trim()
  const password = $('#password').value
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showMessage('请输入正确的邮箱地址', true)
    return
  }
  if (password.length < 6 || password.length > 128 || /\s/.test(password)) {
    showMessage('密码需为 6~128 位且不能包含空格', true)
    return
  }
  if (mode === 'register' && password !== $('#password2').value) {
    showMessage('两次输入的密码不一致', true)
    return
  }
  const button = $('#submit-btn')
  button.disabled = true
  try {
    const path = mode === 'register' ? '/api/auth/register' : '/api/auth/password-login'
    const data = await api(path, { method: 'POST', body: JSON.stringify({ email, password }) })
    localStorage.setItem(TOKEN_KEY, data.token)
    $('#password').value = ''
    $('#password2').value = ''
    $('#message').classList.add('hidden')
    showAccount(data.user)
  } catch (err) {
    showMessage(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' })
  } catch {}
  localStorage.removeItem(TOKEN_KEY)
  showAuth()
  showMessage('已退出登录')
}

$('#tab-login').addEventListener('click', () => setMode('login'))
$('#tab-register').addEventListener('click', () => setMode('register'))
$('#auth-form').addEventListener('submit', submit)
$('#logout-btn').addEventListener('click', logout)
void refresh()
