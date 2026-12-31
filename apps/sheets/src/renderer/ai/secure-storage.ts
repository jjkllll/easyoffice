import type { TaskStateStorage } from './task-memory'

const PREFIXES = [
  'easyoffice.sheets.taskState.v1:',
  'easyoffice.sheets.taskMemory.v1:',
  'easyoffice.sheets.requestMetrics.v1:',
]

const cache = new Map<string, string>()
let useRemote = false
let readyPromise: Promise<void> | null = null

function allowed(key: string): boolean {
  return PREFIXES.some((prefix) => key.startsWith(prefix))
}

function local(): Storage {
  return window.localStorage
}

function legacyEntries(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  try {
    for (const key of Object.keys(local())) {
      if (!allowed(key)) continue
      const value = local().getItem(key)
      if (value !== null) out.push([key, value])
    }
  } catch {
    // unavailable storage behaves as empty
  }
  return out
}

async function initialize(): Promise<void> {
  const bridge = window.desktopApi
  const load = bridge?.sheetsMemoryLoad
  const set = bridge?.sheetsMemorySet
  const remove = bridge?.sheetsMemoryRemove
  const canRemote =
    typeof load === 'function' && typeof set === 'function' && typeof remove === 'function'
  if (canRemote) {
    try {
      const records = await load!()
      if (records && typeof records === 'object') {
        for (const [key, value] of Object.entries(records)) {
          if (allowed(key) && typeof value === 'string') cache.set(key, value)
        }
        useRemote = true
      }
    } catch {
      useRemote = false
    }
  }
  const legacy = legacyEntries()
  if (useRemote) {
    let migrated = true
    for (const [key, value] of legacy) {
      if (!cache.has(key)) {
        cache.set(key, value)
        try {
          if (!(await bridge!.sheetsMemorySet!(key, value))) migrated = false
        } catch {
          migrated = false
        }
      }
    }
    if (migrated) {
      for (const [key] of legacy) {
        try {
          local().removeItem(key)
        } catch {
          // keep for a later retry
        }
      }
    }
  }
}

/** Load (and if needed migrate) the encrypted Sheets memory store once. */
export function sheetsMemoryReady(): Promise<void> {
  if (!readyPromise) readyPromise = initialize().catch(() => undefined)
  return readyPromise
}

export const sheetsMemoryStorage: TaskStateStorage = {
  getItem(key) {
    if (useRemote) return cache.get(key) ?? null
    return local().getItem(key)
  },
  setItem(key, value) {
    if (useRemote) {
      cache.set(key, value)
      void window.desktopApi?.sheetsMemorySet?.(key, value).catch(() => false)
    } else {
      local().setItem(key, value)
    }
  },
  removeItem(key) {
    if (useRemote) {
      cache.delete(key)
      void window.desktopApi?.sheetsMemoryRemove?.(key).catch(() => false)
    } else {
      local().removeItem(key)
    }
  },
}