import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Recurrence of a reminder; every occurrence is a one-shot notification. */
export type ReminderRepeat = 'daily' | 'weekdays' | 'weekly'

/** One pending reminder; due times are stored as ISO UTC strings. */
export interface Reminder {
  id: string
  text: string
  dueAt: string
  createdAt: string
  /** absent for a one-shot reminder */
  repeat?: ReminderRepeat
}

export function normalizeReminderRepeat(raw: unknown): ReminderRepeat | undefined {
  return raw === 'daily' || raw === 'weekdays' || raw === 'weekly' ? raw : undefined
}

/** Next local-time occurrence keeping the same wall-clock time (handles DST). */
export function nextOccurrence(dueAt: string, repeat: ReminderRepeat): string {
  const next = new Date(dueAt)
  const step = repeat === 'weekly' ? 7 : 1
  do {
    next.setDate(next.getDate() + step)
  } while (repeat === 'weekdays' && (next.getDay() === 0 || next.getDay() === 6))
  return next.toISOString()
}

const MAX_REMINDERS = 100
const MAX_TEXT_CHARS = 500
const MAX_DELAY_MINUTES = 60 * 24 * 365
const MAX_TIMER_MS = 2_147_000_000

export function remindersPath(userDataDir: string): string {
  return join(userDataDir, 'assistant-reminders.json')
}

function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS) : ''
}

export function validateReminderDueAt(raw: unknown, now = Date.now()): { ok: true; dueAt: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'dueAt must be an ISO date-time string' }
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) return { ok: false, error: 'dueAt is not a valid date-time' }
  if (parsed <= now + 1_000) return { ok: false, error: 'dueAt must be in the future' }
  if (parsed - now > MAX_DELAY_MINUTES * 60_000) return { ok: false, error: 'dueAt is more than a year away' }
  return { ok: true, dueAt: new Date(parsed).toISOString() }
}

export function resolveReminderDueAt(input: { dueAt?: unknown; delayMinutes?: unknown }, now = Date.now()):
  | { ok: true; dueAt: string }
  | { ok: false; error: string } {
  if (typeof input.delayMinutes === 'number' && Number.isFinite(input.delayMinutes)) {
    const minutes = Math.floor(input.delayMinutes)
    if (minutes < 1 || minutes > MAX_DELAY_MINUTES) {
      return { ok: false, error: `delayMinutes must be between 1 and ${MAX_DELAY_MINUTES}` }
    }
    return { ok: true, dueAt: new Date(now + minutes * 60_000).toISOString() }
  }
  return validateReminderDueAt(input.dueAt, now)
}

export class ReminderManager {
  private reminders: Reminder[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private loaded = false

  constructor(
    private readonly path: string,
    private readonly notify: (reminder: Reminder) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private load(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      if (!existsSync(this.path)) return
      const parsed: unknown = JSON.parse(readFileSync(this.path, 'utf8'))
      if (!Array.isArray(parsed)) return
      for (const item of parsed.slice(0, MAX_REMINDERS)) {
        if (!item || typeof item !== 'object') continue
        const raw = item as Record<string, unknown>
        const text = cleanText(raw.text)
        const id = typeof raw.id === 'string' && raw.id ? raw.id : ''
        const due = typeof raw.dueAt === 'string' ? Date.parse(raw.dueAt) : NaN
        if (!text || !id || !Number.isFinite(due)) continue
        const repeat = normalizeReminderRepeat(raw.repeat)
        this.reminders.push({
          id,
          text,
          dueAt: new Date(due).toISOString(),
          createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
          ...(repeat ? { repeat } : {}),
        })
      }
    } catch {
      this.reminders = []
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temp = `${this.path}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(this.reminders, null, 2), 'utf8')
      renameSync(temp, this.path)
    } catch {
      // persistence is best-effort; the timer still fires in this session
    }
  }

  list(): Reminder[] {
    this.load()
    return [...this.reminders].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
  }

  add(input: { text?: unknown; dueAt?: unknown; delayMinutes?: unknown; repeat?: unknown }):
    | { ok: true; reminder: Reminder }
    | { ok: false; error: string } {
    this.load()
    const text = cleanText(input.text)
    if (!text) return { ok: false, error: 'reminder text must not be empty' }
    if (this.reminders.length >= MAX_REMINDERS) return { ok: false, error: `at most ${MAX_REMINDERS} reminders` }
    const repeat = normalizeReminderRepeat(input.repeat)
    if (input.repeat !== undefined && input.repeat !== null && input.repeat !== '' && !repeat) {
      return { ok: false, error: 'repeat must be daily, weekdays or weekly' }
    }
    const due = resolveReminderDueAt(input, this.now())
    if (!due.ok) return due
    const reminder: Reminder = {
      id: `rem-${randomUUID().slice(0, 8)}`,
      text,
      dueAt: due.dueAt,
      createdAt: new Date(this.now()).toISOString(),
      ...(repeat ? { repeat } : {}),
    }
    this.reminders.push(reminder)
    this.save()
    this.schedule()
    return { ok: true, reminder }
  }

  cancel(id: unknown): { ok: boolean; error?: string } {
    this.load()
    if (typeof id !== 'string' || !id) return { ok: false, error: 'reminder id is required' }
    const index = this.reminders.findIndex((entry) => entry.id === id)
    if (index < 0) return { ok: false, error: 'reminder not found' }
    this.reminders.splice(index, 1)
    this.save()
    this.schedule()
    return { ok: true }
  }

  start(): void {
    this.load()
    this.schedule()
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Fire due or overdue reminders; called at startup and by the timer. */
  private fireDue(): void {
    const now = this.now()
    if (!this.reminders.some((entry) => Date.parse(entry.dueAt) <= now)) {
      this.schedule()
      return
    }
    const remaining: Reminder[] = []
    for (const reminder of this.reminders) {
      if (Date.parse(reminder.dueAt) > now) {
        remaining.push(reminder)
        continue
      }
      try {
        this.notify(reminder)
      } catch {
        // a failed notification must not break the scheduler
      }
      if (reminder.repeat) {
        // advance to the next future occurrence after the missed one
        let cursor = nextOccurrence(reminder.dueAt, reminder.repeat)
        while (Date.parse(cursor) <= now) cursor = nextOccurrence(cursor, reminder.repeat)
        remaining.push({ ...reminder, dueAt: cursor })
      }
    }
    this.reminders = remaining
    this.save()
    this.schedule()
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.reminders.length === 0) return
    const next = Math.min(...this.reminders.map((entry) => Date.parse(entry.dueAt)))
    const delay = Math.max(0, Math.min(MAX_TIMER_MS, next - this.now()))
    this.timer = setTimeout(() => {
      this.timer = null
      this.fireDue()
    }, delay)
  }
}