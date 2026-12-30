const $ = (sel) => document.querySelector(sel)
const TOKEN_KEY = 'eo_user_token'
const token = () => localStorage.getItem(TOKEN_KEY) || ''
let me = null

function showMessage(text, error = false) {
  const el = $('#message')
  el.textContent = text
  el.classList.toggle('error', error === true)
  el.classList.remove('hidden')
  clearTimeout(showMessage.timer)
  showMessage.timer = setTimeout(() => el.classList.add('hidden'), 5000)
}

async function api(path, init = {}) {
  const headers = { 'content-type': 'application/json', ...(init.headers || {}) }
  if (token()) headers.authorization = 'Bearer ' + token()
  const res = await fetch(path, { ...init, headers })
  let data = {}
  try {
    data = await res.json()
  } catch {
    /* no body */
  }
  if (!res.ok) {
    const err = new Error((data.error && data.error.message) || 'HTTP ' + res.status)
    err.status = res.status
    throw err
  }
  return data
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v
    else if (k === 'text') node.textContent = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (v !== undefined && v !== null) node.setAttribute(k, String(v))
  }
  for (const child of children) node.append(child)
  return node
}

function roleSelect(selected, disabled) {
  const sel = el('select')
  for (const role of ['admin', 'editor', 'reviewer', 'viewer']) {
    const opt = el('option', { value: role, text: role })
    if (role === selected) opt.selected = true
    if (disabled) opt.disabled = true
    sel.append(opt)
  }
  return sel
}

async function loadGroups() {
  const data = await api('/api/me/groups')
  renderGroups(data.items || [])
}

function renderGroups(groups) {
  const root = $('#groups')
  root.textContent = ''
  if (!groups.length) {
    root.append(el('p', { class: 'empty', text: '还没有工作组，先在上面创建一个。' }))
    return
  }
  for (const group of groups) {
    const isOwner = group.role === 'owner'
    const canManage = group.role === 'owner' || group.role === 'admin'
    const card = el('section', { class: 'card' })

    const nameInput = el('input', { value: group.name, maxlength: '60' })
    nameInput.dataset.groupName = group.id
    const head = el('div', { class: 'group-head' }, [
      nameInput,
      el('span', { class: 'badge role', text: group.role }),
      el('span', { class: 'badge', text: group.lanVisible ? '局域网可见' : '仅组员可见' }),
    ])
    if (canManage) {
      head.append(
        el('button', {
          class: 'btn small',
          text: '保存名称',
          onclick: async () => {
            try {
              await api('/api/groups/' + group.id, {
                method: 'PATCH',
                body: JSON.stringify({ name: nameInput.value }),
              })
              showMessage('已保存名称')
              await loadGroups()
            } catch (err) {
              showMessage(err.message, true)
            }
          },
        }),
      )
      head.append(
        el('button', {
          class: 'btn small',
          text: '放到局域网可见',
          onclick: async () => {
            try {
              await api('/api/groups/' + group.id, {
                method: 'PATCH',
                body: JSON.stringify({ lanVisible: !group.lanVisible }),
              })
              showMessage(group.lanVisible ? '已改为仅组员可见' : '工作组共享已对局域网可见')
              await loadGroups()
            } catch (err) {
              showMessage(err.message, true)
            }
          },
        }),
      )
    }
    card.append(head)

    const table = el('table', { class: 'members' })
    table.append(
      el('thead', {}, [
        el('tr', {}, [
          el('th', { text: '成员邮箱' }),
          el('th', { text: '角色' }),
          el('th', { text: '' }),
        ]),
      ]),
    )
    const tbody = el('tbody')
    for (const member of group.members || []) {
      const roleEl = el('select')
      for (const role of ['owner', 'admin', 'editor', 'reviewer', 'viewer']) {
        const opt = el('option', { value: role, text: role })
        if (role === member.role) opt.selected = true
        roleEl.append(opt)
      }
      const editableRole =
        canManage && member.role !== 'owner' && !(group.role === 'admin' && member.role === 'admin')
      roleEl.disabled = !editableRole
      roleEl.addEventListener('change', async () => {
        try {
          await api('/api/groups/' + group.id + '/members/' + encodeURIComponent(member.userId), {
            method: 'PATCH',
            body: JSON.stringify({ role: roleEl.value }),
          })
          showMessage('已更新成员角色')
          await loadGroups()
        } catch (err) {
          showMessage(err.message, true)
        }
      })
      const canRemove =
        (isOwner && member.role !== 'owner') ||
        (canManage && member.role !== 'owner' && member.role !== 'admin') ||
        member.userId === (me && me.userId)
      const removeBtn = el('button', {
        class: 'btn small danger',
        text: '移除',
        disabled: canRemove ? undefined : '',
      })
      if (canRemove) {
        removeBtn.addEventListener('click', async () => {
          try {
            await api('/api/groups/' + group.id + '/members/' + encodeURIComponent(member.userId), {
              method: 'DELETE',
            })
            showMessage('已移除成员')
            await loadGroups()
          } catch (err) {
            showMessage(err.message, true)
          }
        })
      }
      tbody.append(
        el('tr', {}, [
          el('td', { text: member.email }),
          el('td', {}, [roleEl]),
          el('td', {}, [removeBtn]),
        ]),
      )
    }
    table.append(tbody)
    card.append(table)

    if (canManage) {
      const emailInput = el('input', {
        placeholder: '成员邮箱（需已注册 EasyOffice 账号）',
        type: 'email',
      })
      const roleSel = roleSelect('editor', false)
      const addBtn = el('button', { class: 'btn primary small', text: '添加 / 更新成员' })
      addBtn.addEventListener('click', async () => {
        try {
          await api('/api/groups/' + group.id + '/members', {
            method: 'POST',
            body: JSON.stringify({ email: emailInput.value, role: roleSel.value }),
          })
          emailInput.value = ''
          showMessage('已保存成员')
          await loadGroups()
        } catch (err) {
          showMessage(err.message, true)
        }
      })
      card.append(el('div', { class: 'member-form' }, [emailInput, roleSel, addBtn]))
    }

    if (isOwner) {
      card.append(
        el('div', { class: 'group-actions' }, [
          el('button', {
            class: 'btn small danger',
            text: '删除工作组',
            onclick: async () => {
              if (!window.confirm('确定删除工作组“' + group.name + '”？')) return
              try {
                await api('/api/groups/' + group.id, { method: 'DELETE' })
                showMessage('已删除工作组')
                await loadGroups()
              } catch (err) {
                showMessage(err.message, true)
              }
            },
          }),
        ]),
      )
    }
    root.append(card)
  }
}

async function init() {
  if (!token()) {
    $('#auth-text').innerHTML =
      '尚未登录。请先前往 <a href="/login/">账号登录页</a> 登录，再返回这里设定工作组。'
    return
  }
  try {
    const data = await api('/api/me')
    me = data.user
    $('#account-email').textContent = me.email
    $('#auth-text').textContent = '已登录：' + me.email
    $('#app').classList.remove('hidden')
    await loadGroups()
  } catch (err) {
    if (err.status === 401) {
      $('#auth-text').innerHTML = '登录已失效，请重新 <a href="/login/">登录</a>。'
    } else {
      $('#auth-text').textContent = '加载失败：' + err.message
    }
  }
}

$('#create-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    await api('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ name: $('#new-name').value, lanVisible: $('#new-lan').checked }),
    })
    $('#new-name').value = ''
    $('#new-lan').checked = false
    showMessage('已创建工作组')
    await loadGroups()
  } catch (err) {
    showMessage(err.message, true)
  }
})

$('#logout-btn').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' })
  } catch {
    /* ignore */
  }
  localStorage.removeItem(TOKEN_KEY)
  location.reload()
})

init()
