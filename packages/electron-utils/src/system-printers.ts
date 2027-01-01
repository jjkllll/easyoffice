/**
 * Windows fallback for installed printer enumeration. Electron's
 * getPrintersAsync() is the primary source (it has the Chromium metadata),
 * but a printer added after the browser process started can be absent from
 * that cached list. Win32_Printer asks the OS directly so a newly installed
 * local/network queue is still visible in the app's printer picker.
 */
import { execFile } from 'node:child_process'

const PS_SCRIPT =
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference='SilentlyContinue'; " +
  "@(Get-CimInstance Win32_Printer | ForEach-Object { $_.Name } | Where-Object { $_ }) | " +
  "Select-Object -Unique | ConvertTo-Json -Compress"

/** Names of printers the OS reports; empty off Windows or when querying fails. */
export function listSystemPrinterNames(timeoutMs = 8000): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve([])
          return
        }
        try {
          const parsed: unknown = JSON.parse(String(stdout).trim())
          const values = Array.isArray(parsed) ? parsed : parsed === null ? [] : [parsed]
          resolve(
            values
              .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
              .map((value) => value.trim()),
          )
        } catch {
          resolve([])
        }
      },
    )
  })
}

/** Merge Chromium's list with OS names without duplicating a queue. */
export function mergePrinterNames(
  primary: readonly { name: string; displayName?: string }[],
  systemNames: readonly string[],
): { name: string; displayName: string }[] {
  const out: { name: string; displayName: string }[] = primary.map((printer) => ({
    name: printer.name,
    displayName: printer.displayName || printer.name,
  }))
  const seen = new Set(out.map((printer) => printer.name.toLowerCase()))
  for (const name of systemNames) {
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, displayName: name })
  }
  return out
}
