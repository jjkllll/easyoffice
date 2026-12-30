/**
 * Optional CUDA runtime package catalogue managed with the local-model
 * catalogue. Operators can point these URLs at the backend download host
 * (easyoffice.top/easyoffice/runtimes/) and change them from the admin page
 * without releasing the desktop app. The app keeps its bundled GitHub URLs as
 * the offline fallback until the catalogue is refreshed.
 */
export interface RuntimePackageEntry {
  label?: string
  url: string
  sha256: string
  archive: string
  binary?: string
  sizeBytes?: number
  minSm?: number
  maxSm?: number
  version?: string
}

export interface RuntimePackagesConfig {
  cuda: {
    libs: Record<string, RuntimePackageEntry & { minCuda: string }>
    llama: Record<string, RuntimePackageEntry[]>
    sd: Record<string, RuntimePackageEntry>
  }
}

const base = () => {
  const raw = process.env.RUNTIME_DL_URL?.trim() || 'https://easyoffice.top/easyoffice/runtimes/'
  return raw.endsWith('/') ? raw : raw + '/'
}

export function defaultRuntimePackages(): RuntimePackagesConfig {
  const root = base()
  const llamaLegacy = {
    label: 'CUDA 12（GTX 10 系，sm_61）',
    archive: 'tar.gz',
    sizeBytes: 86674313,
    minSm: 61,
    maxSm: 61,
    version: 'b13729-mix-2232914',
  }
  const llamaPortable = {
    label: 'CUDA 12（portable，Volta 及以上）',
    archive: 'tar.gz',
    sizeBytes: 681580988,
    minSm: 70,
    maxSm: 120,
    version: 'b13729-mix-2232914',
  }
  const llamaLegacyWin = {
    label: 'CUDA 12（GTX 10 系，sm_61）',
    archive: 'zip',
    sizeBytes: 80096133,
    minSm: 61,
    maxSm: 61,
    version: 'b13729-mix-2232914',
  }
  const llamaPortableWin = {
    label: 'CUDA 12（portable，Volta 及以上）',
    archive: 'zip',
    sizeBytes: 675366197,
    minSm: 70,
    maxSm: 120,
    version: 'b13729-mix-2232914',
  }
  return {
    cuda: {
      libs: {
        'linux-x64': {
          url: root + 'cudart-llama-b13171-bin-ubuntu-cuda-12.8-x64.tar.gz',
          sha256: 'ae71fc04fd352174d58f64280ffec8fef0b082e78abab54cf32b711581878699',
          archive: 'tar.gz',
          sizeBytes: 594373580,
          minCuda: '12.8',
        },
        'win32-x64': {
          url: root + 'cudart-llama-bin-win-cuda-12.4-x64.zip',
          sha256: '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6',
          archive: 'zip',
          sizeBytes: 391443627,
          minCuda: '12.4',
        },
      },
      llama: {
        'linux-x64': [
          {
            ...llamaLegacy,
            url: root + 'app-b13729-mix-2232914-linux-x64-cuda12-legacy.tar.gz',
            sha256: '47654f665c600fbb86becb36d39529ec1c9bb17f11e944b8c3b7c6201f3fac1a',
            binary: 'llama-server',
          },
          {
            ...llamaPortable,
            url: root + 'app-b13729-mix-2232914-linux-x64-cuda12-portable.tar.gz',
            sha256: 'e298b052c6d517febdecb4ef9a165297e0f871fa993b88a8c38bc0caefbfc1e9',
            binary: 'llama-server',
          },
        ],
        'win32-x64': [
          {
            ...llamaLegacyWin,
            url: root + 'app-b13729-mix-2232914-windows-x64-cuda12-legacy.zip',
            sha256: '0c8d71e9ff7f2a357bb227831ded248caee0d30dd74f45438ac82f8c0b8060ff',
            binary: 'llama-server.exe',
          },
          {
            ...llamaPortableWin,
            url: root + 'app-b13729-mix-2232914-windows-x64-cuda12-portable.zip',
            sha256: '24f013aeb695c86538bd5008d9acb4d0197b287a7774165c46a96e83ca7bd059',
            binary: 'llama-server.exe',
          },
        ],
      },
      sd: {
        'linux-x64': {
          label: 'CUDA 12（portable，sm_70–sm_120）',
          url: root + 'sd-master-982-0518b34-u44c0022-bin-Linux-Ubuntu-22.04-x86_64-cuda12.zip',
          sha256: '7ca3a51328456333d1e648dfaa56b91072223265c9d78a8dbf84952099f38f55',
          archive: 'zip',
          binary: 'sd-server',
          sizeBytes: 201130019,
          minSm: 70,
          maxSm: 120,
          version: 'master-982-0518b34-u44c0022',
        },
        'win32-x64': {
          label: 'CUDA 12（portable，sm_70–sm_120）',
          url: root + 'sd-master-982-0518b34-u44c0022-bin-win-cuda12-x64.zip',
          sha256: '3a44a20c7e8c711034da91d6a9ea50cc4e18a73144e48c70f077398dcfb009ce',
          archive: 'zip',
          binary: 'sd-server.exe',
          sizeBytes: 196021551,
          minSm: 70,
          maxSm: 120,
          version: 'master-982-0518b34-u44c0022',
        },
      },
    },
  }
}
