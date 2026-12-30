import { useEffect, useState } from 'react'
import type { TFunc } from './locale'

interface MemoryEntry {
  id: string
  content: string
  createdAt: string
  updatedAt: string
}

/** Settings → AI memory: view, edit, add and delete what the assistant remembers. */
export function MemoryPane({ t }: { t: TFunc }) {
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null)
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (typeof window.aiOffice?.listMemories !== 'function') {
      setEntries([])
      return
    }
    try {
      const list = await window.aiOffice.listMemories()
      setEntries(Array.isArray(list) ? list : [])
    } catch {
      setEntries([])
      setNotice(t('memFail'))
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only load
  }, [])

  const add = async (): Promise<void> => {
    const content = draft.trim()
    if (!content || busy) return
    setBusy(true)
    setNotice('')
    try {
      if (typeof window.aiOffice?.rememberMemory !== 'function') return
      const result = await window.aiOffice.rememberMemory(content)
      if (!result.ok) {
        setNotice(result.error ?? t('memFail'))
        return
      }
      setDraft('')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const saveEdit = async (id: string): Promise<void> => {
    const content = editDraft.trim()
    if (!content || busy) return
    setBusy(true)
    setNotice('')
    try {
      if (typeof window.aiOffice?.updateMemory !== 'function') return
      const result = await window.aiOffice.updateMemory(id, content)
      if (!result.ok) {
        setNotice(result.error ?? t('memFail'))
        return
      }
      setEditingId(null)
      setEditDraft('')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (busy || !window.confirm(t('memDeleteConfirm'))) return
    setBusy(true)
    setNotice('')
    try {
      if (typeof window.aiOffice?.forgetMemory !== 'function') return
      const result = await window.aiOffice.forgetMemory(id)
      if (!result.ok) {
        setNotice(result.error ?? t('memFail'))
        return
      }
      await load()
    } finally {
      setBusy(false)
    }
  }

  const ordered = entries ? [...entries].reverse() : []

  return (
    <>
      <h3 className="set-pane-title">{t('setSecMemory')}</h3>
      <div className="set-field-desc">{t('memDesc')}</div>
      <div className="set-mem-add">
        <textarea
          value={draft}
          rows={2}
          placeholder={t('memAddPlaceholder')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void add()
          }}
        />
        <button
          type="button"
          className="set-btn"
          disabled={busy || !draft.trim()}
          onClick={() => void add()}
        >
          {t('memAdd')}
        </button>
      </div>
      {notice && <div className="set-field-desc set-intg-notice">{notice}</div>}
      {entries === null ? null : ordered.length === 0 ? (
        <div className="set-field-desc">{t('memEmpty')}</div>
      ) : (
        <ul className="set-mem-list">
          {ordered.map((entry) => (
            <li key={entry.id} className="set-mem-item">
              {editingId === entry.id ? (
                <div className="set-mem-edit">
                  <textarea
                    value={editDraft}
                    rows={2}
                    onChange={(event) => setEditDraft(event.target.value)}
                  />
                  <div className="set-mem-actions">
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy || !editDraft.trim()}
                      onClick={() => void saveEdit(entry.id)}
                    >
                      {t('memSave')}
                    </button>
                    <button
                      type="button"
                      className="set-btn"
                      onClick={() => {
                        setEditingId(null)
                        setEditDraft('')
                      }}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="set-mem-content">{entry.content}</div>
                  <div className="set-mem-actions">
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() => {
                        setEditingId(entry.id)
                        setEditDraft(entry.content)
                      }}
                    >
                      {t('memEdit')}
                    </button>
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() => void remove(entry.id)}
                    >
                      {t('memDelete')}
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}