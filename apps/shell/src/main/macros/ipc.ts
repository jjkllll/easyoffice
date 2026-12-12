import { app, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { MACRO_CHANNELS, MACRO_MAX_BYTES } from '../../../../../packages/macros/src'
import {
  readMacroOrder,
  restoreBuiltins,
  writeMacroOrder,
  appendRunLog,
  deleteMacro,
  listHistory,
  listMacros,
  macrosRoot,
  saveMacro,
  watchMacros,
} from './store'
import { cancelMacroStep, expandMacroFiles, pickMacroDir, runMacroStep } from './run-step'

/** Registered exactly once by the shell: every editor window shares the same macro folder. */
let registered = false

export function registerMacroIpc(): void {
  if (registered) return
  registered = true

  ipcMain.handle(MACRO_CHANNELS.list, () => listMacros())

  ipcMain.handle(MACRO_CHANNELS.save, (_event, raw: unknown) => {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MACRO_MAX_BYTES) {
      return { ok: false, error: 'invalid macro payload' }
    }
    return saveMacro(raw)
  })

  ipcMain.handle(MACRO_CHANNELS.delete, (_event, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'invalid macro id' }
    return deleteMacro(id)
  })

  ipcMain.handle(MACRO_CHANNELS.history, (_event, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, versions: [], error: 'invalid macro id' }
    return listHistory(id)
  })

  ipcMain.handle(MACRO_CHANNELS.runStep, (_event, raw: unknown) => runMacroStep(raw))

  ipcMain.handle(MACRO_CHANNELS.cancelStep, (_event, requestId: unknown) => {
    cancelMacroStep(requestId)
  })

  ipcMain.handle(MACRO_CHANNELS.expand, (_event, raw: unknown) => expandMacroFiles(raw))

  ipcMain.handle(MACRO_CHANNELS.pickDir, (event) => pickMacroDir(event.sender))

  ipcMain.handle(MACRO_CHANNELS.logRun, (_event, raw: unknown) => {
    appendRunLog(raw)
  })

  ipcMain.handle(MACRO_CHANNELS.getOrder, (_event, app: unknown) =>
    readMacroOrder(typeof app === 'string' ? app : ''),
  )

  ipcMain.handle(MACRO_CHANNELS.setOrder, (_event, app: unknown, ids: unknown) => {
    writeMacroOrder(typeof app === 'string' ? app : '', ids)
  })

  ipcMain.handle(MACRO_CHANNELS.restoreBuiltins, () => {
    restoreBuiltins()
  })

  ipcMain.handle(MACRO_CHANNELS.openFolder, async (_event, which: unknown) => {
    const dir = which === 'logs' ? join(macrosRoot(), 'logs') : macrosRoot()
    await shell.openPath(dir)
  })

  app.once('before-quit', watchMacros())
}
