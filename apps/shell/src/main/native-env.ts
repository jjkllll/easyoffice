import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { app } from 'electron'

/**
 * Windows runtime DLLs shipped with the installer (MSVC C/C++ runtime and the
 * Vulkan loader). Native children (llama-server, sd-server, the matting
 * utility process) must find them even on a clean Windows without the
 * Microsoft VC++ redistributable — see docs/windows-native-runtime-design.md.
 */
const WIN_RUNTIME_DIR = 'win-runtime'

const WINDOWS_EXIT_HINTS: Record<number, string> = {
  0xc0000135:
    '缺少运行库 DLL（Visual C++ 2015-2022 运行库或 Vulkan 加载器）；请使用完整安装包并确认 resources/win-runtime 存在',
  0xc000007b: 'DLL 架构不匹配或镜像损坏（需要 64 位运行库）',
  0xc0000139: 'DLL 入口点缺失（系统中的 Visual C++ 运行库版本过旧）',
  0xc000001d: 'CPU 不支持该二进制所需的指令集',
  0xc0000005: '进程访问冲突崩溃',
}

/** Human-readable reason for a Windows NTSTATUS exit code, when known. */
export function windowsExitHint(code: number | null | undefined): string | undefined {
  if (typeof code !== 'number') return undefined
  return WINDOWS_EXIT_HINTS[code >>> 0]
}

export function windowsRuntimeDllDirs(): string[] {
  if (process.platform !== 'win32') return []
  let appPath = ''
  try {
    appPath = app.getAppPath()
  } catch {
    // test/custom harness without an Electron app path
  }
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, WIN_RUNTIME_DIR)] : []),
    ...(appPath
      ? [
          join(appPath, '..', '..', 'build', WIN_RUNTIME_DIR),
          join(appPath, 'build', WIN_RUNTIME_DIR),
        ]
      : []),
  ]
  return [...new Set(candidates)].filter((dir) => existsSync(dir))
}

/** Where the optional shared CUDA 12 libraries were unpacked, when present. */
export function cudaRuntimeLibDirs(): string[] {
  try {
    const dir = join(app.getPath('userData'), 'cuda', `${process.platform}-${process.arch}`)
    return existsSync(join(dir, '.installed')) ? [dir] : []
  } catch {
    return []
  }
}

/** Environment for native children with bundled DLLs and optional CUDA libs on the search path. */
export function nativeRuntimeEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const dirs = [...windowsRuntimeDllDirs(), ...cudaRuntimeLibDirs()]
  if (dirs.length === 0) return baseEnv
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  if (process.platform === 'win32') {
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    env[pathKey] = [...dirs, env[pathKey] ?? ''].filter(Boolean).join(delimiter)
  } else {
    const ldKey = 'LD_LIBRARY_PATH'
    env[ldKey] = [...dirs, env[ldKey] ?? ''].filter(Boolean).join(delimiter)
  }
  return env
}
