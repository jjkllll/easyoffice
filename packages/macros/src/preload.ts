import type {
  MacroBridge,
  MacroDeleteResult,
  MacroExpandResult,
  MacroHistoryResult,
  MacroListResult,
  MacroPickDirResult,
  MacroStepOutcome,
  MacroSaveResult,
} from './types'
import { MACRO_CHANNELS } from './types'

/** The slice of Electron's ipcRenderer the bridge needs (structural, so no electron import). */
export interface MacroIpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(channel: string, listener: (event: unknown) => void): void
  removeListener(channel: string, listener: (event: unknown) => void): void
}

/**
 * Build the renderer-side macro bridge. Preload scripts pass their real
 * ipcRenderer: keeping this module free of electron is what lets the renderer
 * bundle and the unit tests share it.
 */
export function createMacroBridge(ipc: MacroIpcRenderer): MacroBridge {
  return {
    list: async () => (await ipc.invoke(MACRO_CHANNELS.list)) as MacroListResult,
    save: async (text: string) => (await ipc.invoke(MACRO_CHANNELS.save, text)) as MacroSaveResult,
    remove: async (id: string) =>
      (await ipc.invoke(MACRO_CHANNELS.delete, id)) as MacroDeleteResult,
    history: async (id: string) =>
      (await ipc.invoke(MACRO_CHANNELS.history, id)) as MacroHistoryResult,
    runStep: async (request) =>
      (await ipc.invoke(MACRO_CHANNELS.runStep, request)) as MacroStepOutcome,
    cancelStep: async (requestId: string) => {
      await ipc.invoke(MACRO_CHANNELS.cancelStep, requestId)
    },
    expand: async (request) =>
      (await ipc.invoke(MACRO_CHANNELS.expand, request)) as MacroExpandResult,
    pickDir: async () => (await ipc.invoke(MACRO_CHANNELS.pickDir)) as MacroPickDirResult,
    logRun: async (entry: unknown) => {
      await ipc.invoke(MACRO_CHANNELS.logRun, entry)
    },
    getOrder: async (app: string) => {
      const ids = await ipc.invoke(MACRO_CHANNELS.getOrder, app)
      return Array.isArray(ids) ? (ids as string[]) : []
    },
    setOrder: async (app: string, ids: string[]) => {
      await ipc.invoke(MACRO_CHANNELS.setOrder, app, ids)
    },
    restoreBuiltins: async () => {
      await ipc.invoke(MACRO_CHANNELS.restoreBuiltins)
    },
    openFolder: async (which?: 'macros' | 'logs') => {
      await ipc.invoke(MACRO_CHANNELS.openFolder, which ?? 'macros')
    },
    onChanged: (handler: () => void): (() => void) => {
      const listener = (): void => handler()
      ipc.on(MACRO_CHANNELS.changed, listener)
      return () => ipc.removeListener(MACRO_CHANNELS.changed, listener)
    },
  }
}
