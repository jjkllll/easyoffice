import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type PlanStatus = 'pending' | 'in_progress' | 'completed'

export interface PlanItem {
  content: string
  status: PlanStatus
}

const MAX_ITEMS = 20
const MAX_CONTENT_CHARS = 240

function keyFor(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
}

function cleanItems(raw: unknown): PlanItem[] {
  if (!Array.isArray(raw)) return []
  const items: PlanItem[] = []
  for (const entry of raw.slice(0, MAX_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const content = typeof record.content === 'string' ? record.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CONTENT_CHARS) : ''
    const status = record.status
    if (!content || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) continue
    items.push({ content, status })
  }
  return items
}

/** Latest multi-step plan of one home conversation; empty when absent. */
export function getPlan(userDataDir: string, sessionId: string): PlanItem[] {
  if (!sessionId) return []
  const path = join(userDataDir, 'assistant-plans', `${keyFor(sessionId)}.json`)
  try {
    if (!existsSync(path)) return []
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const items =
      parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? cleanItems((parsed as { items: unknown }).items)
        : []
    return items.slice(0, MAX_ITEMS)
  } catch {
    return []
  }
}

/** Replace the stored plan; an empty list clears it. */
export function savePlan(userDataDir: string, sessionId: string, rawItems: unknown): PlanItem[] {
  if (!sessionId) return []
  const items = cleanItems(rawItems)
  const dir = join(userDataDir, 'assistant-plans')
  const path = join(dir, `${keyFor(sessionId)}.json`)
  try {
    mkdirSync(dir, { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ items, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    renameSync(temp, path)
  } catch {
    // plan persistence is best-effort; the in-memory plan still drives the UI
  }
  return items
}