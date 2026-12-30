// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../src/renderer/src/locale'
import { KbManagePage } from '../src/renderer/src/KbManagePage'
import type { KbManageStatusView, KbSettingsView } from '../src/shared/home-api'

const SETTINGS: KbSettingsView = {
  sources: [{ id: 's1', kind: 'folder', path: '/kb/docs', addedAt: 1 }],
  embedding: {
    provider: 'local-llama',
    localModelId: 'qwen3-embedding-0.6b-q8',
    baseUrl: '',
    apiKey: '',
    model: '',
    dims: 1024,
    queryPrefix: '',
    docPrefix: '',
  },
  merge: {
    enabled: true,
    docSimThreshold: 0.9,
    coverageThreshold: 0.8,
    chunkSimThreshold: 0.9,
    lexThreshold: 0.45,
  },
  minScore: 0.28,
  share: false,
  discover: false,
  port: 8473,
  key: '',
  peerName: 'test-node',
  seeds: [],
}

const STATUS: KbManageStatusView = {
  counts: { docs: 1, locations: 2, chunks: 3, embedded: 3, pending: 0, failed: 0 },
  syncing: false,
  embedding: false,
  embeddingState: 'ready',
  profile: {
    provider: 'local-llama',
    modelId: 'qwen3-embedding-0.6b-q8',
    revision: 'r1',
    dims: 1024,
    maxTokens: 32768,
  },
  model: {
    id: 'qwen3-embedding-0.6b-q8',
    label: 'Qwen3 Embedding 0.6B (Q8_0)',
    installed: true,
    weightGB: 0.6,
    dims: 1024,
  },
  download: null,
  lastError: '',
  sharing: false,
  discovering: false,
  hostPort: null,
  hostError: '',
  addresses: [],
  peers: [],
}

const DOCS = [
  {
    docId: 'd-1',
    status: 'ok' as const,
    contentHash: 'abc',
    bodyChars: 12,
    truncated: false,
    chunks: 3,
    embedded: 3,
    pending: 0,
    failed: 0,
    mergeChecked: true,
    updatedAt: 1,
    locations: [
      {
        relPath: 'a.md',
        name: 'a.md',
        folder: 'docs',
        ext: 'md',
        sizeBytes: 12,
        mtimeMs: 1,
        canonical: true,
        mergeSimilarity: null,
      },
      {
        relPath: 'b.md',
        name: 'b.md',
        folder: 'docs',
        ext: 'md',
        sizeBytes: 12,
        mtimeMs: 2,
        canonical: false,
        mergeSimilarity: 0.95,
      },
    ],
  },
]

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let bridge: Record<string, ReturnType<typeof vi.fn>>

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  bridge = {
    kbGetSettings: vi.fn(async () => SETTINGS),
    kbSetSettings: vi.fn(async () => SETTINGS),
    kbAddSource: vi.fn(async () => ({ ok: true, added: 1 })),
    kbRemoveSource: vi.fn(async () => SETTINGS),
    kbStatus: vi.fn(async () => STATUS),
    kbDocuments: vi.fn(async () => DOCS),
    kbRefreshIndex: vi.fn(async () => undefined),
    kbReembedAll: vi.fn(async () => undefined),
    kbTestEmbedding: vi.fn(async () => ({ ok: true, detail: '1024 dims in 10 ms', dims: 1024 })),
    kbInstallEmbeddingModel: vi.fn(async () => ({ ok: true })),
    kbExport: vi.fn(async () => ({ ok: true, documents: 1, path: '/tmp/kb.json' })),
    kbImport: vi.fn(async () => ({ ok: true, imported: 1 })),
  }
  window.aiOffice = bridge as unknown as Window['aiOffice']
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(LocaleProvider, { initial: 'zh', children: createElement(KbManagePage) }))
    await Promise.resolve()
    await Promise.resolve()
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function button(text: string): HTMLButtonElement {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    (b.textContent ?? '').trim().includes(text),
  )!
}

describe('KbManagePage', () => {
  it('shows sources, status, embedding, merge, data and dimension sections', () => {
    const text = container.textContent ?? ''
    expect(text).toContain('知识库来源')
    expect(text).toContain('/kb/docs')
    expect(text).toContain('已收录文档')
    expect(text).toContain('a.md')
    expect(text).toContain('已合并 2 个位置')
    expect(text).toContain('嵌入模型')
    expect(text).toContain('Qwen3 Embedding 0.6B (Q8_0)')
    expect(text).toContain('检索与相似合并')
    expect(text).toContain('局域网共享')
    expect(text).toContain('在线节点')
    expect(text).toContain('导出与导入')
    expect(text).toContain('知识库维度说明')
    expect(text).toContain('向量检索可用')
  })

  it('wires add source, save, test and export actions to the bridge', async () => {
    await act(async () => button('添加目录').click())
    expect(bridge.kbAddSource).toHaveBeenCalledWith('folder')
    await act(async () => {
      button('保存设置').click()
      await Promise.resolve()
    })
    expect(bridge.kbSetSettings).toHaveBeenCalledWith(
      expect.objectContaining({ minScore: 0.28, merge: SETTINGS.merge }),
    )
    await act(async () => {
      button('测试连接').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(bridge.kbTestEmbedding).toHaveBeenCalled()
    await act(async () => {
      button('导出知识库').click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(bridge.kbExport).toHaveBeenCalled()
    expect(container.textContent).toContain('已导出 1 篇文档')
  })

  it('has an embedding auto-start switch and saves it', async () => {
    const label = [...container.querySelectorAll('label')].find((entry) =>
      (entry.textContent ?? '').includes('应用启动时自动启动嵌入模型'),
    )
    expect(label).toBeTruthy()
    const checkbox = label!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(false)
    await act(async () => {
      checkbox.click()
    })
    await act(async () => {
      button('保存设置').click()
      await Promise.resolve()
    })
    expect(bridge.kbSetSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        embedding: expect.objectContaining({ autoStart: true }),
      }),
    )
  })
})
