import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import qrcode from 'qrcode-generator'
import type { TransferShareItem, TransferSnapshot } from '../../shared/file-transfer-api'
import type {
  ServiceGroup,
  ServiceGroupList,
  ServiceGroupResult,
} from '../../shared/service-groups-api'
import type {
  ContactItem,
  ContactOverviewResult,
  ContactSharesResult,
  LlmShareItem,
  LlmShareListResult,
} from '../../shared/service-contacts-api'

const EMPTY: TransferSnapshot = {
  running: false,
  urls: [],
  account: { loggedIn: false },
  groups: [],
  contacts: [],
  outbox: [],
  received: [],
  nearby: [],
}

const EMPTY_CONTACTS: ContactOverviewResult = {
  loggedIn: false,
  overview: { contacts: [], incoming: [], outgoing: [] },
}
const EMPTY_LLM: LlmShareListResult = { ok: false, loggedIn: false, items: [] }
const CONTACT_MIME = 'application/x-easyoffice-contact'

const ADD_ROLES = ['admin', 'editor', 'reviewer', 'viewer'] as const
const ROLE_LABEL: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  editor: '编辑',
  reviewer: '审阅',
  viewer: '查看',
}

function formatBytes(value: number): string {
  const bytes = Number(value ?? 0)
  if (!Number.isFinite(bytes) || bytes <= 0) return bytes === 0 ? '0 B' : ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

function formatClock(ms: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function groupRoleLabel(role: string): string {
  return ROLE_LABEL[role] || role
}

function scopeLabel(share: TransferShareItem): string {
  if (share.scope === 'group') return '工作组：' + (share.groupName || '未知工作组')
  if (share.scope === 'contact') return '联系人可见'
  return '局域网可见'
}

function GroupCard({
  group,
  meUserId,
  onResult,
  onDropContact,
}: {
  group: ServiceGroup
  meUserId: string
  onResult: (result: ServiceGroupResult) => void
  onDropContact: (group: ServiceGroup, contact: ContactItem) => void
}): React.JSX.Element {
  const [name, setName] = useState(group.name)
  const [email, setEmail] = useState('')
  const [addRole, setAddRole] = useState<string>('editor')
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    setName(group.name)
  }, [group.name])

  const act = (promise: Promise<ServiceGroupResult>) => {
    void promise.then(onResult)
  }

  const isOwner = group.role === 'owner'
  const canManage = isOwner || group.role === 'admin'

  const onDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(CONTACT_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }
  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragOver(false)
  }
  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(CONTACT_MIME)) return
    event.preventDefault()
    event.stopPropagation()
    setDragOver(false)
    try {
      const raw = event.dataTransfer.getData(CONTACT_MIME)
      const contact = JSON.parse(raw) as { userId?: unknown; email?: unknown }
      if (typeof contact.userId !== 'string' || typeof contact.email !== 'string') return
      onDropContact(group, {
        userId: contact.userId,
        email: contact.email,
        since: '',
      })
    } catch {
      // ignore foreign drag payloads
    }
  }

  return (
    <section
      className={'file-transfer-section lan-group-card' + (dragOver ? ' drop-target' : '')}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="lan-group-head">
        <input
          className="lan-group-input lan-group-name-input"
          value={name}
          maxLength={60}
          disabled={!canManage}
          onChange={(event) => setName(event.target.value)}
          aria-label="工作组名称"
        />
        {canManage && (
          <button
            className="file-transfer-btn small"
            disabled={!name.trim() || name.trim() === group.name}
            onClick={() => act(window.aiOffice.updateServiceGroup(group.id, { name: name.trim() }))}
          >
            保存名称
          </button>
        )}
        <span className="file-transfer-badge">{groupRoleLabel(group.role)}</span>
        <span className={'file-transfer-badge' + (group.lanVisible ? ' accent' : '')}>
          {group.lanVisible ? '局域网可见' : '仅组员可见'}
        </span>
        {canManage && (
          <button
            className="file-transfer-btn small"
            onClick={() =>
              act(
                window.aiOffice.updateServiceGroup(group.id, {
                  lanVisible: !group.lanVisible,
                }),
              )
            }
          >
            {group.lanVisible ? '改为仅组员可见' : '放到局域网可见'}
          </button>
        )}
        {isOwner && (
          <button
            className="file-transfer-btn small danger"
            onClick={() => {
              if (!window.confirm('确定删除工作组“' + group.name + '”？')) return
              act(window.aiOffice.deleteServiceGroup(group.id))
            }}
          >
            删除工作组
          </button>
        )}
      </div>

      <div className="lan-group-members">
        {group.members.map((member) => {
          const editableRole =
            canManage &&
            member.role !== 'owner' &&
            !(group.role === 'admin' && member.role === 'admin')
          const canRemove =
            member.role !== 'owner' &&
            (isOwner || (canManage && member.role !== 'admin') || member.userId === meUserId)
          return (
            <div key={member.userId} className="file-transfer-row">
              <div className="file-transfer-row-main">
                <span className="file-transfer-name">{member.email}</span>
                <span className="file-transfer-meta">
                  {groupRoleLabel(member.role)}
                  {member.userId === meUserId ? ' · 我' : ''}
                </span>
              </div>
              <div className="lan-group-member-actions">
                {editableRole ? (
                  <select
                    className="file-transfer-select"
                    value={member.role}
                    aria-label={'修改 ' + member.email + ' 的角色'}
                    onChange={(event) =>
                      act(
                        window.aiOffice.setServiceGroupMemberRole(
                          group.id,
                          member.userId,
                          event.target.value,
                        ),
                      )
                    }
                  >
                    {ADD_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {groupRoleLabel(role)}
                      </option>
                    ))}
                  </select>
                ) : null}
                {canRemove && (
                  <button
                    className="file-transfer-btn small danger"
                    onClick={() =>
                      act(window.aiOffice.removeServiceGroupMember(group.id, member.userId))
                    }
                  >
                    移除
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {canManage && (
        <form
          className="lan-group-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (!email.trim()) return
            act(window.aiOffice.addServiceGroupMember(group.id, email.trim(), addRole))
            setEmail('')
          }}
        >
          <input
            className="lan-group-input"
            type="email"
            placeholder="成员邮箱（需已注册 EasyOffice 账号）"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-label="成员邮箱"
          />
          <select
            className="file-transfer-select"
            value={addRole}
            onChange={(event) => setAddRole(event.target.value)}
            aria-label="新成员角色"
          >
            {ADD_ROLES.map((role) => (
              <option key={role} value={role}>
                {groupRoleLabel(role)}
              </option>
            ))}
          </select>
          <button
            className="file-transfer-btn small primary"
            type="submit"
            disabled={!email.trim()}
          >
            添加 / 更新成员
          </button>
        </form>
      )}
    </section>
  )
}

export function LanGroupManager(): React.JSX.Element {
  const [tab, setTab] = useState<'lan' | 'people'>('lan')
  const [snapshot, setSnapshot] = useState<TransferSnapshot>(EMPTY)
  const [groupList, setGroupList] = useState<ServiceGroupList | null>(null)
  const [groupLoading, setGroupLoading] = useState(true)
  const [contacts, setContacts] = useState<ContactOverviewResult>(EMPTY_CONTACTS)
  const [contactsLoading, setContactsLoading] = useState(true)
  const [llmShares, setLlmShares] = useState<LlmShareListResult>(EMPTY_LLM)
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null)
  const [selectedContactShares, setSelectedContactShares] = useState<ContactSharesResult | null>(
    null,
  )
  const [sharesLoading, setSharesLoading] = useState(false)
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set())
  const [downloading, setDownloading] = useState<Set<string>>(new Set())
  const [nodeBusy, setNodeBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [copiedUrl, setCopiedUrl] = useState('')
  const [newName, setNewName] = useState('')
  const [newLanVisible, setNewLanVisible] = useState(false)
  const [contactEmail, setContactEmail] = useState('')
  const [contactNote, setContactNote] = useState('')
  const [llmName, setLlmName] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [llmProvider, setLlmProvider] = useState('')
  const [llmEndpoint, setLlmEndpoint] = useState('')
  const [llmNote, setLlmNote] = useState('')
  const copyTimerRef = useRef<number | null>(null)

  const loadGroups = useCallback(async () => {
    setGroupLoading(true)
    try {
      setGroupList(await window.aiOffice.getServiceGroups())
    } catch (err) {
      setGroupList({ loggedIn: false, groups: [], error: String((err as Error)?.message ?? err) })
    } finally {
      setGroupLoading(false)
    }
  }, [])

  const loadContacts = useCallback(async () => {
    setContactsLoading(true)
    try {
      setContacts(await window.aiOffice.getContacts())
    } catch (err) {
      setContacts({
        loggedIn: false,
        error: String((err as Error)?.message ?? err),
        overview: { contacts: [], incoming: [], outgoing: [] },
      })
    } finally {
      setContactsLoading(false)
    }
  }, [])

  const loadLlmShares = useCallback(async () => {
    try {
      setLlmShares(await window.aiOffice.getLlmShares())
    } catch (err) {
      setLlmShares({
        ok: false,
        loggedIn: false,
        message: String((err as Error)?.message ?? err),
        items: [],
      })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void window.aiOffice
        .getFileTransferState()
        .then((next) => {
          if (!cancelled) setSnapshot(next)
        })
        .catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (tab !== 'people') return
    void loadGroups()
    void loadContacts()
    void loadLlmShares()
  }, [tab, loadGroups, loadContacts, loadLlmShares])

  useEffect(() => {
    if (!selectedContactId) {
      setSelectedContactShares(null)
      return
    }
    let cancelled = false
    setSharesLoading(true)
    void window.aiOffice
      .getContactShares(selectedContactId)
      .then((result) => {
        if (!cancelled) setSelectedContactShares(result)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSelectedContactShares({
            ok: false,
            message: String((err as Error)?.message ?? err),
            llmShares: [],
          })
        }
      })
      .finally(() => {
        if (!cancelled) setSharesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedContactId])

  const primaryUrl = snapshot.primaryUrl ?? ''
  const qrSvg = useMemo(() => {
    if (!primaryUrl) return ''
    try {
      const qr = qrcode(0, 'M')
      qr.addData(primaryUrl)
      qr.make()
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
    } catch {
      return ''
    }
  }, [primaryUrl])

  const copyText = (text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedUrl(text)
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => setCopiedUrl(''), 1500)
      })
      .catch(() => undefined)
  }

  const toggleNode = () => {
    setNodeBusy(true)
    const task = snapshot.running
      ? window.aiOffice.stopFileTransfer()
      : window.aiOffice.startFileTransfer()
    void task
      .then((next) => {
        setSnapshot(next)
        setMessage({
          text: next.running ? '局域网服务已启动' : '局域网服务已停止，其他设备暂时看不到本机共享',
          error: false,
        })
      })
      .catch((err: unknown) => {
        setMessage({ text: '操作失败：' + String((err as Error)?.message ?? err), error: true })
      })
      .finally(() => setNodeBusy(false))
  }

  const onGroupResult = (result: ServiceGroupResult) => {
    if (result.list) setGroupList(result.list)
    if (result.message) setMessage({ text: result.message, error: !result.ok })
    else if (!result.ok) setMessage({ text: '操作失败', error: true })
    else setMessage(null)
  }

  const reloadPeople = () => {
    void loadContacts()
    void window.aiOffice.refreshFileTransferAccount()
  }

  const sendContactRequest = () => {
    const email = contactEmail.trim()
    if (!email) return
    void window.aiOffice
      .sendContactRequest(email, contactNote.trim() || undefined)
      .then((result) => {
        setMessage({ text: result.message, error: !result.ok })
        if (result.ok) {
          setContactEmail('')
          setContactNote('')
          reloadPeople()
        }
      })
  }

  const respondRequest = (id: string, accept: boolean) => {
    const task = accept
      ? window.aiOffice.acceptContactRequest(id)
      : window.aiOffice.rejectContactRequest(id)
    void task.then((result) => {
      setMessage({ text: result.message, error: !result.ok })
      if (result.ok) reloadPeople()
    })
  }

  const removeContact = (contact: ContactItem) => {
    if (!window.confirm('确定解除与 ' + contact.email + ' 的联系人关系？')) return
    void window.aiOffice.removeContact(contact.userId).then((result) => {
      setMessage({ text: result.message, error: !result.ok })
      if (result.ok) {
        if (selectedContactId === contact.userId) setSelectedContactId(null)
        reloadPeople()
      }
    })
  }

  const createGroup = () => {
    const name = newName.trim()
    if (!name) return
    const picked = contacts.overview.contacts.filter((contact) =>
      selectedContactIds.has(contact.userId),
    )
    void window.aiOffice.createServiceGroup(name, newLanVisible).then(async (result) => {
      onGroupResult(result)
      if (!result.ok) return
      const created = result.group
      if (created && picked.length > 0) {
        for (const contact of picked) {
          const added = await window.aiOffice.addServiceGroupMember(
            created.id,
            contact.email,
            'editor',
          )
          if (!added.ok) {
            setMessage({
              text: '创建成功，但添加 ' + contact.email + ' 失败：' + added.message,
              error: true,
            })
            break
          }
        }
      }
      setNewName('')
      setNewLanVisible(false)
      setSelectedContactIds(new Set())
      await loadGroups()
    })
  }

  const dropContactOnGroup = (group: ServiceGroup, contact: ContactItem) => {
    if (group.members.some((member) => member.userId === contact.userId)) {
      setMessage({ text: contact.email + ' 已经在该工作组中', error: false })
      return
    }
    void window.aiOffice
      .addServiceGroupMember(group.id, contact.email, 'editor')
      .then(onGroupResult)
  }

  const toggleSelectedContact = (userId: string, checked: boolean) => {
    setSelectedContactIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(userId)
      else next.delete(userId)
      return next
    })
  }

  const removeShare = (id: string) => {
    void window.aiOffice.removeFileTransferOutbox(id).then(setSnapshot)
  }

  const revealReceived = (id: string) => {
    void window.aiOffice.revealFileTransferReceived(id)
  }

  const downloadPeerShare = (nodeId: string, share: TransferShareItem) => {
    const key = nodeId + ':' + share.id
    if (downloading.has(key)) return
    setDownloading((prev) => new Set(prev).add(key))
    setMessage(null)
    void window.aiOffice
      .downloadFileTransferShare(nodeId, share.id)
      .then((result) => setMessage({ text: result.message, error: !result.ok }))
      .finally(() => {
        setDownloading((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      })
  }

  const createLlmShare = () => {
    const name = llmName.trim()
    const model = llmModel.trim()
    if (!name || !model) {
      setMessage({ text: '共享名称和模型名称不能为空', error: true })
      return
    }
    void window.aiOffice
      .createLlmShare({
        name,
        model,
        ...(llmProvider.trim() ? { provider: llmProvider.trim() } : {}),
        ...(llmEndpoint.trim() ? { endpoint: llmEndpoint.trim() } : {}),
        ...(llmNote.trim() ? { note: llmNote.trim() } : {}),
      })
      .then((result) => {
        setMessage({ text: result.message, error: !result.ok })
        if (result.ok) {
          setLlmName('')
          setLlmModel('')
          setLlmProvider('')
          setLlmEndpoint('')
          setLlmNote('')
          void loadLlmShares()
        }
      })
  }

  const toggleLlmShare = (item: LlmShareItem) => {
    void window.aiOffice.updateLlmShare(item.id, { enabled: !item.enabled }).then((result) => {
      setMessage({ text: result.message, error: !result.ok })
      if (result.ok) void loadLlmShares()
    })
  }

  const deleteLlmShare = (item: LlmShareItem) => {
    if (!window.confirm('确定删除共享 LLM“' + item.name + '”？')) return
    void window.aiOffice.deleteLlmShare(item.id).then((result) => {
      setMessage({ text: result.message, error: !result.ok })
      if (result.ok) void loadLlmShares()
    })
  }

  const groups = groupList?.groups ?? []
  const overview = contacts.overview
  const selectedContact = overview.contacts.find((contact) => contact.userId === selectedContactId)
  const nearbyPeer = selectedContact
    ? snapshot.nearby.find((peer) => peer.ownerId === selectedContact.userId)
    : undefined
  const contactDocs = nearbyPeer
    ? nearbyPeer.shares.filter((share) => share.scope === 'contact')
    : []
  const myContactDocs = snapshot.outbox.filter((share) => share.scope === 'contact')

  return (
    <div className="file-transfer-page lan-group-page">
      <header className="file-transfer-head">
        <div>
          <h1 className="file-transfer-title">局域网与组管理</h1>
          <p className="file-transfer-sub">
            管理本机的局域网共享服务、联系人与工作组；可通过邮箱申请联系人，确认后互相查看共享文档与共享
            LLM，并可把联系人拖入工作组。
          </p>
        </div>
      </header>

      <div className="lan-group-tabs" role="tablist" aria-label="局域网与组管理">
        <button
          role="tab"
          aria-selected={tab === 'lan'}
          className={'lan-group-tab' + (tab === 'lan' ? ' active' : '')}
          onClick={() => setTab('lan')}
        >
          局域网管理
        </button>
        <button
          role="tab"
          aria-selected={tab === 'people'}
          className={'lan-group-tab' + (tab === 'people' ? ' active' : '')}
          onClick={() => setTab('people')}
        >
          联系人与工作组
        </button>
      </div>

      {message && (
        <p className={'file-transfer-message' + (message.error ? ' error' : '')}>{message.text}</p>
      )}

      {tab === 'lan' ? (
        <>
          <section className="file-transfer-connect">
            <div className="file-transfer-qr">
              {qrSvg ? (
                <div className="file-transfer-qr-svg" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              ) : (
                <span className="file-transfer-qr-missing">二维码不可用</span>
              )}
            </div>
            <div className="file-transfer-connect-info">
              <h2>局域网服务</h2>
              <p className="file-transfer-hint">
                {snapshot.running
                  ? '服务运行中 · 设备名称：' + (snapshot.deviceName || 'EasyOffice')
                  : '服务已停止：其他设备暂时看不到本机的共享文件，也不会发现本设备。'}
              </p>
              <div className="lan-group-actions">
                <button
                  className="file-transfer-btn primary"
                  disabled={nodeBusy}
                  onClick={toggleNode}
                >
                  {snapshot.running ? '停止局域网服务' : '启动局域网服务'}
                </button>
                <button
                  className="file-transfer-btn"
                  disabled={!snapshot.receiveDir}
                  onClick={() => void window.aiOffice.openFileTransferDir()}
                >
                  打开接收文件夹
                </button>
              </div>
              {snapshot.running &&
                (primaryUrl ? (
                  <ul className="file-transfer-urls">
                    {snapshot.urls.map((url) => (
                      <li key={url}>
                        <code>{url}</code>
                        <button className="file-transfer-btn small" onClick={() => copyText(url)}>
                          {copiedUrl === url ? '已复制' : '复制'}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="file-transfer-warning">
                    未检测到局域网地址。请先连接 Wi-Fi 或网线。
                  </p>
                ))}
              {!snapshot.running && snapshot.error && (
                <p className="file-transfer-warning">{snapshot.error}</p>
              )}
            </div>
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>本机共享文件</h2>
              <span className="file-transfer-path">{snapshot.outbox.length + ' 个'}</span>
            </div>
            {snapshot.outbox.length > 0 ? (
              <ul className="file-transfer-list">
                {snapshot.outbox.map((item) => (
                  <li key={item.id} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{item.name}</span>
                      <span className="file-transfer-meta">
                        {formatBytes(item.size)} · {scopeLabel(item)} ·{' '}
                        {item.downloadCount > 0
                          ? '已被下载 ' + item.downloadCount + ' 次'
                          : '等待访问'}
                      </span>
                    </div>
                    <button
                      className="file-transfer-btn small"
                      onClick={() => removeShare(item.id)}
                    >
                      取消共享
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">
                还没有共享文件。在「文件传输」面板拖入或选择文件即可共享到局域网、工作组或联系人。
              </p>
            )}
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>附近设备</h2>
              <span className="file-transfer-path">{snapshot.nearby.length + ' 台'}</span>
            </div>
            {snapshot.nearby.length > 0 ? (
              <ul className="file-transfer-list">
                {snapshot.nearby.map((peer) => (
                  <li key={peer.nodeId} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{peer.name}</span>
                      <span className="file-transfer-meta">
                        {peer.address}
                        {peer.ownerEmail ? ' · ' + peer.ownerEmail : ''} · 对当前账号可见{' '}
                        {peer.shares.length} 个共享
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">
                暂未发现其他在线设备。确保同一局域网、防火墙允许“专用网络”并已启动服务。
              </p>
            )}
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>接收文件</h2>
              {snapshot.receiveDir && (
                <span className="file-transfer-path">{snapshot.receiveDir}</span>
              )}
            </div>
            {snapshot.received.length > 0 ? (
              <ul className="file-transfer-list">
                {snapshot.received.map((item) => (
                  <li key={item.id} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{item.name}</span>
                      <span className="file-transfer-meta">
                        {formatBytes(item.size)} · {formatClock(item.receivedAt)}
                      </span>
                    </div>
                    <button
                      className="file-transfer-btn small"
                      onClick={() => revealReceived(item.id)}
                    >
                      在文件夹中显示
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">还没有接收到文件。</p>
            )}
          </section>
        </>
      ) : (
        <div className="lan-people-layout">
          <aside className="lan-contacts-col">
            <section className="file-transfer-section">
              <div className="file-transfer-section-head">
                <h2>联系人</h2>
                <span className="file-transfer-path">{overview.contacts.length + ' 位'}</span>
              </div>
              {contactsLoading && !contacts.loggedIn && !contacts.error && (
                <p className="file-transfer-empty">正在读取联系人…</p>
              )}
              {!contacts.loggedIn &&
                !contactsLoading &&
                (contacts.error ? (
                  <p className="file-transfer-warning">读取联系人失败：{contacts.error}</p>
                ) : (
                  <p className="file-transfer-warning">
                    请先在主界面「云文件」登录官网账号，再管理联系人与工作组。
                  </p>
                ))}
              {contacts.loggedIn && overview.incoming.length > 0 && (
                <div className="lan-request-list">
                  {overview.incoming.map((request) => (
                    <div key={request.id} className="lan-request-row">
                      <div className="file-transfer-row-main">
                        <span className="file-transfer-name">
                          {request.fromEmail} 申请添加你为联系人
                        </span>
                        <span className="file-transfer-meta">
                          {request.message ? '留言：' + request.message : '对方没有填写说明'}
                        </span>
                      </div>
                      <div className="lan-group-member-actions">
                        <button
                          className="file-transfer-btn small primary"
                          onClick={() => respondRequest(request.id, true)}
                        >
                          同意
                        </button>
                        <button
                          className="file-transfer-btn small"
                          onClick={() => respondRequest(request.id, false)}
                        >
                          拒绝
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {contacts.loggedIn && overview.outgoing.length > 0 && (
                <p className="file-transfer-hint">
                  已发出申请，等待对方确认：
                  {overview.outgoing.map((request) => request.toEmail).join('、')}
                </p>
              )}
              {contacts.loggedIn &&
                (overview.contacts.length > 0 ? (
                  <ul className="file-transfer-list">
                    {overview.contacts.map((contact) => (
                      <li
                        key={contact.userId}
                        className={
                          'file-transfer-row lan-contact-row' +
                          (selectedContactId === contact.userId ? ' selected' : '')
                        }
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData(
                            CONTACT_MIME,
                            JSON.stringify({ userId: contact.userId, email: contact.email }),
                          )
                          event.dataTransfer.effectAllowed = 'copy'
                        }}
                        onClick={() => setSelectedContactId(contact.userId)}
                      >
                        <input
                          type="checkbox"
                          checked={selectedContactIds.has(contact.userId)}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) =>
                            toggleSelectedContact(contact.userId, event.target.checked)
                          }
                          aria-label={'选择联系人 ' + contact.email}
                        />
                        <div className="file-transfer-row-main">
                          <span className="file-transfer-name">
                            <span className="lan-mutual-icon" title="相互联系人" aria-hidden="true">
                              ⚭
                            </span>
                            {contact.email}
                          </span>
                          <span className="file-transfer-meta">相互联系人 · 可拖到右侧工作组</span>
                        </div>
                        <div className="lan-group-member-actions">
                          <button
                            className="file-transfer-btn small"
                            onClick={(event) => {
                              event.stopPropagation()
                              setSelectedContactId(contact.userId)
                            }}
                          >
                            查看
                          </button>
                          <button
                            className="file-transfer-btn small danger"
                            onClick={(event) => {
                              event.stopPropagation()
                              removeContact(contact)
                            }}
                          >
                            解除
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="file-transfer-empty">还没有联系人，输入对方注册邮箱发送申请。</p>
                ))}
              {contacts.loggedIn && (
                <form
                  className="lan-group-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    sendContactRequest()
                  }}
                >
                  <input
                    className="lan-group-input"
                    type="email"
                    placeholder="对方注册邮箱"
                    value={contactEmail}
                    onChange={(event) => setContactEmail(event.target.value)}
                    aria-label="申请联系人邮箱"
                  />
                  <input
                    className="lan-group-input"
                    placeholder="申请说明（可选）"
                    maxLength={200}
                    value={contactNote}
                    onChange={(event) => setContactNote(event.target.value)}
                    aria-label="申请说明"
                  />
                  <button
                    className="file-transfer-btn small primary"
                    type="submit"
                    disabled={!contactEmail.trim()}
                  >
                    申请添加联系人
                  </button>
                </form>
              )}
            </section>
          </aside>

          <div className="lan-groups-col">
            {selectedContact && (
              <section className="file-transfer-section lan-contact-detail">
                <div className="file-transfer-section-head">
                  <h2>
                    <span className="lan-mutual-icon" aria-hidden="true">
                      ⚭
                    </span>
                    {selectedContact.email}
                  </h2>
                  <button
                    className="file-transfer-btn small"
                    onClick={() => setSelectedContactId(null)}
                  >
                    关闭
                  </button>
                </div>
                <div className="lan-detail-block">
                  <h3>对方共享给我的文档</h3>
                  {contactDocs.length > 0 && nearbyPeer ? (
                    <ul className="file-transfer-list">
                      {contactDocs.map((share) => {
                        const key = nearbyPeer.nodeId + ':' + share.id
                        const busy = downloading.has(key)
                        return (
                          <li key={share.id} className="file-transfer-row">
                            <div className="file-transfer-row-main">
                              <span className="file-transfer-name">{share.name}</span>
                              <span className="file-transfer-meta">
                                {formatBytes(share.size)} · 来自 {nearbyPeer.name}
                              </span>
                            </div>
                            <button
                              className="file-transfer-btn small primary"
                              disabled={busy}
                              onClick={() => downloadPeerShare(nearbyPeer.nodeId, share)}
                            >
                              {busy ? '下载中…' : '下载'}
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  ) : (
                    <p className="file-transfer-empty">
                      {nearbyPeer
                        ? '对方当前没有对你共享的文档。'
                        : '未在当前局域网发现对方的 EasyOffice。对方需在线、处于同一局域网，并把文档设为“联系人可见”。'}
                    </p>
                  )}
                </div>
                <div className="lan-detail-block">
                  <h3>对方共享给我的 LLM</h3>
                  {sharesLoading ? (
                    <p className="file-transfer-empty">正在读取…</p>
                  ) : selectedContactShares && selectedContactShares.llmShares.length > 0 ? (
                    <ul className="file-transfer-list">
                      {selectedContactShares.llmShares.map((item) => (
                        <li key={item.id} className="file-transfer-row">
                          <div className="file-transfer-row-main">
                            <span className="file-transfer-name">{item.name}</span>
                            <span className="file-transfer-meta">
                              {item.provider} / {item.model}
                              {item.note ? ' · ' + item.note : ''}
                              {item.endpoint ? ' · ' + item.endpoint : ''}
                            </span>
                          </div>
                          {item.endpoint && (
                            <button
                              className="file-transfer-btn small"
                              onClick={() => copyText(item.endpoint || '')}
                            >
                              {copiedUrl === item.endpoint ? '已复制' : '复制接口地址'}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="file-transfer-empty">
                      对方没有共享 LLM 给你（共享条目不含密钥，仅提供模型与接口信息）。
                    </p>
                  )}
                </div>
                <div className="lan-detail-block">
                  <h3>我对所有联系人共享的文档</h3>
                  {myContactDocs.length > 0 ? (
                    <ul className="file-transfer-list">
                      {myContactDocs.map((item) => (
                        <li key={item.id} className="file-transfer-row">
                          <div className="file-transfer-row-main">
                            <span className="file-transfer-name">{item.name}</span>
                            <span className="file-transfer-meta">{formatBytes(item.size)}</span>
                          </div>
                          <button
                            className="file-transfer-btn small"
                            onClick={() => removeShare(item.id)}
                          >
                            取消共享
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="file-transfer-empty">
                      还没有面向联系人的共享文档。在「文件传输」添加文件时，共享范围选择“联系人可见”，联系人即可在详情里看到并下载。
                    </p>
                  )}
                </div>
              </section>
            )}

            <section className="file-transfer-section">
              <div className="file-transfer-section-head">
                <h2>工作组</h2>
                <span className="file-transfer-path">
                  {groupList?.loggedIn ? groups.length + ' 个' : ''}
                </span>
              </div>
              {groupLoading && !groupList ? (
                <p className="file-transfer-empty">正在读取工作组…</p>
              ) : !groupList?.loggedIn ? (
                <p className="file-transfer-empty">
                  {groupList?.error
                    ? '读取工作组失败：' + groupList.error
                    : '请先在主界面「云文件」登录官网账号，再管理联系人与工作组。'}
                </p>
              ) : (
                <>
                  <form
                    className="lan-group-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      createGroup()
                    }}
                  >
                    <input
                      className="lan-group-input"
                      placeholder="新工作组名称（可把左侧勾选的联系人一起拉入）"
                      maxLength={60}
                      value={newName}
                      onChange={(event) => setNewName(event.target.value)}
                      aria-label="新工作组名称"
                    />
                    <label className="lan-group-check">
                      <input
                        type="checkbox"
                        checked={newLanVisible}
                        onChange={(event) => setNewLanVisible(event.target.checked)}
                      />
                      对局域网可见
                    </label>
                    <button
                      className="file-transfer-btn primary"
                      type="submit"
                      disabled={!newName.trim()}
                    >
                      {selectedContactIds.size > 0
                        ? '创建工作组（含 ' + selectedContactIds.size + ' 位联系人）'
                        : '创建工作组'}
                    </button>
                  </form>
                  <p className="file-transfer-hint">
                    把左侧联系人拖到工作组卡片即可拉入（角色为编辑）；也可勾选联系人后创建工作组。
                  </p>
                  {groups.length === 0 ? (
                    <p className="file-transfer-empty">还没有工作组，先在上面创建一个。</p>
                  ) : (
                    groups.map((group) => (
                      <GroupCard
                        key={group.id}
                        group={group}
                        meUserId={groupList.userId ?? ''}
                        onResult={onGroupResult}
                        onDropContact={dropContactOnGroup}
                      />
                    ))
                  )}
                </>
              )}
            </section>

            {contacts.loggedIn && (
              <section className="file-transfer-section">
                <div className="file-transfer-section-head">
                  <h2>我发布的共享 LLM</h2>
                  <span className="file-transfer-path">
                    {llmShares.ok ? llmShares.items.length + ' 个' : ''}
                  </span>
                </div>
                <p className="file-transfer-hint">
                  这里发布的条目只对联系人可见，联系人可以在你的详情里看到名称、模型与可选接口地址；不包含
                  API 密钥。
                </p>
                {llmShares.items.length > 0 && (
                  <ul className="file-transfer-list">
                    {llmShares.items.map((item) => (
                      <li key={item.id} className="file-transfer-row">
                        <div className="file-transfer-row-main">
                          <span className="file-transfer-name">{item.name}</span>
                          <span className="file-transfer-meta">
                            {item.provider} / {item.model}
                            {item.endpoint ? ' · ' + item.endpoint : ''}
                            {item.note ? ' · ' + item.note : ''} ·{' '}
                            {item.enabled ? '启用中' : '已停用'}
                          </span>
                        </div>
                        <div className="lan-group-member-actions">
                          <button
                            className="file-transfer-btn small"
                            onClick={() => toggleLlmShare(item)}
                          >
                            {item.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            className="file-transfer-btn small danger"
                            onClick={() => deleteLlmShare(item)}
                          >
                            删除
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <form
                  className="lan-group-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    createLlmShare()
                  }}
                >
                  <input
                    className="lan-group-input"
                    placeholder="共享名称，如：局域网 Qwen"
                    maxLength={60}
                    value={llmName}
                    onChange={(event) => setLlmName(event.target.value)}
                    aria-label="共享 LLM 名称"
                  />
                  <input
                    className="lan-group-input"
                    placeholder="模型名，如 qwen3-8b"
                    maxLength={80}
                    value={llmModel}
                    onChange={(event) => setLlmModel(event.target.value)}
                    aria-label="模型名称"
                  />
                  <input
                    className="lan-group-input"
                    placeholder="提供方（可选，如 custom）"
                    maxLength={40}
                    value={llmProvider}
                    onChange={(event) => setLlmProvider(event.target.value)}
                    aria-label="提供方"
                  />
                  <input
                    className="lan-group-input"
                    placeholder="接口地址（可选，http/https）"
                    maxLength={300}
                    value={llmEndpoint}
                    onChange={(event) => setLlmEndpoint(event.target.value)}
                    aria-label="接口地址"
                  />
                  <input
                    className="lan-group-input"
                    placeholder="说明（可选）"
                    maxLength={300}
                    value={llmNote}
                    onChange={(event) => setLlmNote(event.target.value)}
                    aria-label="共享说明"
                  />
                  <button
                    className="file-transfer-btn primary"
                    type="submit"
                    disabled={!llmName.trim() || !llmModel.trim()}
                  >
                    发布共享 LLM
                  </button>
                </form>
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
