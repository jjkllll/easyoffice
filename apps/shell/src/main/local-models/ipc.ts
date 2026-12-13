import { app, ipcMain } from 'electron'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import { statfsSync } from 'node:fs'
import { probeMachine, type MachineProfile } from '../../../../../packages/local-models/src'

/**
 * Machine profile for the local-model pages. Probing is best-effort: a blocked
 * command or a missing driver yields "unknown", never an error the UI has to
 * handle. Results are cached for the process lifetime; the page can ask again.
 */

let cached: MachineProfile | null = null

function run(command: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 3000, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, stdout: '' })
        return
      }
      resolve({ ok: true, stdout: String(stdout) })
    })
  })
}

function diskFreeGB(target: string): number | undefined {
  try {
    const stats = statfsSync(target)
    return (Number(stats.bavail) * Number(stats.bsize)) / 1024 ** 3
  } catch {
    return undefined
  }
}

export async function probeThisMachine(): Promise<MachineProfile> {
  const modelsDir = app.getPath('userData')
  const profile = await probeMachine({
    platform: process.platform,
    arch: process.arch,
    cpu: () => {
      const logical = availableParallelism()
      return Array.from({ length: logical }, () => ({
        model: cpus()[0]?.model ?? 'Unknown CPU',
        cores: logical,
      }))
    },
    totalMemoryGB: () => totalmem() / 1024 ** 3,
    run,
    diskFreeGB,
    modelsDir,
  })
  cached = profile
  return profile
}

export function registerLocalModelIpc(): void {
  ipcMain.handle('local-models:machine', () => cached ?? probeThisMachine())
  ipcMain.handle('local-models:reprobe', () => {
    cached = null
    return probeThisMachine()
  })
}
