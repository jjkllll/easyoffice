import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

/**
 * Local runtime port/process helpers.
 *
 * A bind probe is the only reliable "is this port free" test: an HTTP probe
 * misses listeners that do not answer, or answers slowly. And a llama-server
 * left behind by a crashed instance still holds its reserved port, so the
 * caller can identify and reclaim its own orphan before treating the port as
 * someone else's.
 */

const HOST = '127.0.0.1'

/** True when a server can bind HOST:port right now. */
export function portFree(port: number, host = HOST): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true))
    })
  })
}

/** A port the OS hands out for HOST, or null when even that fails. */
export function ephemeralFreePort(host = HOST): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(null))
    server.listen({ port: 0, host, exclusive: true }, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : null
      server.close(() => resolve(port))
    })
  })
}

/**
 * Is this command line one of our llama-server processes? The API key is the
 * per-install secret in userData and the port pins the listener we collided on.
 */
export function isOwnedLlamaServerCommand(
  commandLine: string,
  port: number,
  apiKey: string,
): boolean {
  return (
    /(^|[\\/ ])llama-server(?:\.exe)?(\s|$)/i.test(commandLine) &&
    commandLine.includes('--port ' + port) &&
    commandLine.includes('--api-key ' + apiKey)
  )
}

/** Parse one Windows netstat -ano output for a listening port's owning PID. */
export function parseNetstatListeningPid(output: string, port: number): number | null {
  for (const raw of output.split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(raw)
    if (!match || Number(match[1]) !== port) continue
    const pid = Number(match[2])
    if (pid > 0) return pid
  }
  return null
}

function capture(command: string, args: string[], timeoutMs: number): string | null {
  try {
    const out = execFileSync(command, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.trim() || null
  } catch {
    return null
  }
}

/** PID listening on port for HOST, when the OS tools can tell us. */
export function listeningPid(port: number): number | null {
  if (process.platform === 'win32') {
    const out = capture('netstat', ['-ano', '-p', 'TCP'], 3000)
    return out ? parseNetstatListeningPid(out, port) : null
  }
  const lsof = capture('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'], 3000)
  if (lsof) {
    const pid = Number(lsof.split(/\s+/)[0])
    if (Number.isInteger(pid) && pid > 0) return pid
  }
  const ss = capture('ss', ['-ltnp'], 3000)
  if (ss) {
    for (const line of ss.split(/\r?\n/)) {
      if (!line.includes(':' + port + ' ')) continue
      const pidText = /pid=(\d+)/.exec(line)?.[1]
      if (pidText) return Number(pidText)
    }
  }
  return null
}

/** Full command line of a live process, or null when it cannot be read. */
export function processCommandLine(pid: number): string | null {
  if (process.platform === 'win32') {
    const script =
      '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' +
      pid +
      '"; if ($p) { $p.CommandLine }'
    return capture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 6000)
  }
  if (process.platform === 'linux') {
    try {
      const text = readFileSync('/proc/' + pid + '/cmdline', 'utf8')
        .replace(/\0/g, ' ')
        .trim()
      return text || null
    } catch {
      return null
    }
  }
  return capture('ps', ['-p', String(pid), '-o', 'command='], 3000)
}

/** Terminate one process; force sends SIGKILL / taskkill /F. */
export function terminatePid(pid: number, force = false): boolean {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
        stdio: 'ignore',
      })
    } else {
      process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
    }
    return true
  } catch {
    return false
  }
}
