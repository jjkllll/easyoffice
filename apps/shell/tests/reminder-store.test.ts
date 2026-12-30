import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ReminderManager, nextOccurrence, remindersPath, resolveReminderDueAt } from '../src/main/reminder-store'

let dirs: string[] = []
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-rem-'))
  dirs.push(dir)
  return remindersPath(dir)
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('reminder scheduling', () => {
  it('validates due times and delay bounds', () => {
    const now = Date.UTC(2026, 0, 1, 0, 0, 0)
    expect(resolveReminderDueAt({ delayMinutes: 30 }, now).ok).toBe(true)
    expect(resolveReminderDueAt({ delayMinutes: 0 }, now).ok).toBe(false)
    expect(resolveReminderDueAt({ delayMinutes: 60 * 24 * 400 }, now).ok).toBe(false)
    expect(resolveReminderDueAt({ dueAt: 'not a date' }, now).ok).toBe(false)
    expect(resolveReminderDueAt({ dueAt: new Date(now - 1000).toISOString() }, now).ok).toBe(false)
    const ok = resolveReminderDueAt({ dueAt: new Date(now + 60_000).toISOString() }, now)
    expect(ok.ok).toBe(true)
  })

  it('adds, lists, persists and cancels reminders', () => {
    const path = tempPath()
    const notify = [] as string[]
    const manager = new ReminderManager(path, (r) => notify.push(r.text))
    const added = manager.add({ text: 'Call the client', delayMinutes: 30 })
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.reminder.id).toMatch(/^rem-/)
    expect(manager.list()).toHaveLength(1)
    // a second manager reads the same persisted reminder
    const second = new ReminderManager(path, (r) => notify.push(r.text))
    expect(second.list()[0]?.text).toBe('Call the client')
    expect(second.cancel('missing').ok).toBe(false)
    expect(second.cancel(added.reminder.id).ok).toBe(true)
    expect(second.list()).toEqual([])
    expect(second.add({ text: '   ' }).ok).toBe(false)
  })

  it('fires a due reminder with a notification and removes it', async () => {
    const path = tempPath()
    const fired: string[] = []
    const manager = new ReminderManager(path, (r) => fired.push(r.text))
    const dueAt = new Date(Date.now() + 1300).toISOString()
    const added = manager.add({ text: 'Stand up', dueAt })
    expect(added.ok).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 1700))
    expect(fired).toEqual(['Stand up'])
    expect(manager.list()).toEqual([])
  }, 5000)

  it('computes next occurrences and keeps recurring reminders', async () => {
    // 2026-01-02 is a Friday; weekdays skips the weekend to Monday
    const friday = new Date(2026, 0, 2, 9, 0, 0)
    const monday = new Date(nextOccurrence(friday.toISOString(), 'weekdays'))
    expect(monday.getDay()).toBe(1)
    expect(monday.getHours()).toBe(9)
    const weekly = new Date(nextOccurrence(friday.toISOString(), 'weekly'))
    expect(weekly.getDate()).toBe(9)
    expect(weekly.getHours()).toBe(9)
    const path = tempPath()
    const fired: string[] = []
    const manager = new ReminderManager(path, (r) => fired.push(r.text))
    const dueAt = new Date(Date.now() + 1300).toISOString()
    const added = manager.add({ text: 'Daily standup', dueAt, repeat: 'daily' })
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.reminder.repeat).toBe('daily')
    await new Promise((resolve) => setTimeout(resolve, 1700))
    expect(fired).toEqual(['Daily standup'])
    const remaining = manager.list()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.repeat).toBe('daily')
    expect(Date.parse(remaining[0]!.dueAt)).toBeGreaterThan(Date.parse(dueAt))
    expect(manager.add({ text: 'x', delayMinutes: 5, repeat: 'hourly' }).ok).toBe(false)
  }, 6000)
})
