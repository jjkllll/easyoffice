const TOKEN_KEY = 'eo_user_token'
const $ = (sel) => document.querySelector(sel)
let mode = 'login'
let resetStep = 'code'
let cooldownTimer = null

function showMessage(text, error = false) {
  const el = $('#message')
  el.textContent = text
  el.classList.remove('hidden')
  el.classList.toggle('error', error)
}

function stopCooldown() {
  if (cooldownTimer) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
  const btn = $('#send-code-btn')
  btn.disabled = false
  btn.textContent = '获取验证码'
}

function startCooldown(seconds) {
  stopCooldown()
  let left = seconds
  const btn = $('#send-code-btn')
  const paint = () => {
    btn.disabled = left > 0
    btn.textContent = left > 0 ? `重新获取（${left}s）` : '获取验证码'
  }
  paint()
  cooldownTimer = setInterval(() => {
    left -= 1
    if (left <= 0) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
      paint()
    } else {
      paint()
    }
  }, 1000)
}

function paintResetStep() {
  const isReset = mode === 'reset'
  const codeStep = isReset && resetStep === 'code'
  const passwordStep = isReset && resetStep === 'password'
  $('#send-code-btn').classList.toggle('hidden', !codeStep)
  $('#code-row').classList.toggle('hidden', !codeStep)
  $('#password-field').classList.toggle('hidden', codeStep)
  $('#confirm-row').classList.toggle('hidden', mode !== 'register' && !passwordStep)
  $('#submit-btn').classList.toggle('hidden', codeStep)
  $('#submit-btn').textContent = passwordStep
    ? '重置密码'
    : mode === 'register'
      ? '注册并登录'
      : '登录'
  $('#password-label').textContent = isReset ? '新密码' : '密码'
  $('#confirm-label').textContent = isReset ? '确认新密码' : '确认密码'
  $('#email').disabled = passwordStep
}

function setResetStep(next) {
  resetStep = next
  paintResetStep()
}

function setMode(next) {
  mode = next
  resetStep = 'code'
  const isReset = next === 'reset'
  $('.tabs').classList.toggle('hidden', isReset)
  $('#reset-back').classList.toggle('hidden', !isReset)
  $('#forgot-btn').classList.toggle('hidden', next !== 'login')
  $('#tab-login').classList.toggle('active', next === 'login')
  $('#tab-login').setAttribute('aria-selected', String(next === 'login'))
  $('#tab-register').classList.toggle('active', next === 'register')
  $('#tab-register').setAttribute('aria-selected', String(next === 'register'))
  $('#password').autocomplete = next === 'login' ? 'current-password' : 'new-password'
  paintResetStep()
  $('#message').classList.add('hidden')
  if (!isReset) stopCooldown()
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

async function sendResetCode() {
  const email = $('#email').value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showMessage('请输入正确的邮箱地址', true)
    return
  }
  const button = $('#send-code-btn')
  button.disabled = true
  try {
    const data = await api('/api/auth/password-reset/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    })
    const ttl = data.ttlMin ?? 10
    const dev = data.devCode ? `（开发验证码：${data.devCode}）` : ''
    showMessage(`如果该邮箱已注册，4 位验证码已发送（${ttl} 分钟内有效）${dev}`)
    startCooldown(60)
  } catch (err) {
    showMessage(err.message, true)
    button.disabled = false
  }
}

async function verifyResetCode() {
  const email = $('#email').value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showMessage('请输入正确的邮箱地址', true)
    return
  }
  const code = $('#code').value.trim()
  if (!/^\d{4}$/.test(code)) {
    showMessage('请输入 4 位验证码', true)
    return
  }
  const button = $('#verify-code-btn')
  button.disabled = true
  try {
    await api('/api/auth/password-reset/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    })
    setResetStep('password')
    showMessage('验证码正确，请设置新密码')
    $('#password').focus()
  } catch (err) {
    showMessage(err.message, true)
  } finally {
    button.disabled = false
  }
}

async function submit(event) {
  event.preventDefault()
  const email = $('#email').value.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showMessage('请输入正确的邮箱地址', true)
    return
  }
  if (mode === 'reset') {
    if (resetStep === 'code') {
      await verifyResetCode()
      return
    }
    const code = $('#code').value.trim()
    const password = $('#password').value
    if (password.length < 6 || password.length > 128 || /\s/.test(password)) {
      showMessage('新密码需为 6~128 位且不能包含空格', true)
      return
    }
    if (password !== $('#password2').value) {
      showMessage('两次输入的密码不一致', true)
      return
    }
    const button = $('#submit-btn')
    button.disabled = true
    try {
      const data = await api('/api/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ email, code, password }),
      })
      localStorage.setItem(TOKEN_KEY, data.token)
      $('#code').value = ''
      $('#password').value = ''
      $('#password2').value = ''
      $('#message').classList.add('hidden')
      showAccount(data.user)
    } catch (err) {
      showMessage(err.message, true)
    } finally {
      button.disabled = false
    }
    return
  }
  const password = $('#password').value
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
  setMode('login')
  showMessage('已退出登录')
}

$('#tab-login').addEventListener('click', () => setMode('login'))
$('#tab-register').addEventListener('click', () => setMode('register'))
$('#forgot-btn').addEventListener('click', () => setMode('reset'))
$('#back-login').addEventListener('click', () => setMode('login'))
$('#send-code-btn').addEventListener('click', () => void sendResetCode())
$('#verify-code-btn').addEventListener('click', () => void verifyResetCode())
$('#auth-form').addEventListener('submit', submit)
$('#logout-btn').addEventListener('click', logout)
setMode('login')
void refresh()
