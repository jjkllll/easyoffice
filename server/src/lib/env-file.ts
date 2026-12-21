import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 源码（src/lib）与构建产物（dist/lib）均位于 server/ 下两级
const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/**
 * 加载 server/ 目录下的 .env 与 secrets.env（明文机密文件，已被 .gitignore 忽略）。
 * 仅填充 process.env 中尚未设置的变量，显式环境变量（如 systemd EnvironmentFile）优先。
 */
export function loadServerEnvFiles(root: string = SERVER_ROOT): void {
  for (const name of ['secrets.env', '.env']) {
    const file = path.join(root, name)
    try {
      if (!existsSync(file)) continue
      const values = parseEnvFile(readFileSync(file, 'utf8'))
      for (const [key, value] of Object.entries(values)) {
        if (value !== '' && !process.env[key]) process.env[key] = value
      }
    } catch (err) {
      console.warn(`[easyoffice-server] 读取 ${name} 失败：${(err as Error)?.message ?? err}`)
    }
  }
}
