import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from './locale'
import './kb-manage.css'
import type {
  KbDocumentView,
  KbEmbeddingConfigView,
  KbManageStatusView,
  KbMergeConfigView,
  KbSettingsView,
} from '../../shared/home-api'

interface KbPageText {
  title: string
  subtitle: string
  statusTitle: string
  sources: string
  documents: string
  locations: string
  chunks: string
  embedded: string
  pending: string
  failed: string
  statusSyncing: string
  statusEmbedding: string
  statusIdle: string
  statusReady: string
  statusLexical: string
  refreshNow: string
  reembedAll: string
  loading: string
  operationFailed: string
  profileLine: string
  noProfile: string
  sourcesTitle: string
  sourcesDesc: string
  addFolder: string
  addFile: string
  removeSource: string
  sourcesEmpty: string
  docsTitle: string
  docsDesc: string
  docsEmpty: string
  merged: string
  statusOk: string
  statusNameOnly: string
  statusError: string
  pieces: string
  docCap: string
  embeddingTitle: string
  embeddingDesc: string
  provider: string
  providerLocal: string
  providerOpenAi: string
  localModel: string
  installed: string
  missing: string
  download: string
  downloading: string
  downloadDone: string
  downloadFailed: string
  embeddingAutoStart: string
  embeddingAutoStartHint: string
  endpointUrl: string
  endpointKey: string
  endpointModel: string
  endpointDims: string
  endpointUrlHint: string
  queryPrefix: string
  docPrefix: string
  testEmbedding: string
  testing: string
  testOk: string
  testFail: string
  save: string
  saved: string
  saving: string
  embeddingHint: string
  mergeTitle: string
  mergeDesc: string
  mergeEnabled: string
  mergeDocSim: string
  mergeCoverage: string
  mergeChunkSim: string
  mergeLex: string
  minScore: string
  thresholdHint: string
  lanTitle: string
  lanDesc: string
  lanShare: string
  lanDiscover: string
  lanPort: string
  lanKey: string
  lanKeyHint: string
  lanPeerName: string
  lanSeeds: string
  lanSeedsHint: string
  lanHostRunning: string
  lanHostStopped: string
  lanPeersTitle: string
  lanPeersEmpty: string
  lanPeerCompatible: string
  lanPeerIncompatible: string
  lanShareHint: string
  lanFirewallHint: string
  lanAddresses: string
  lanGenerateKey: string
  dataTitle: string
  dataDesc: string
  exportBtn: string
  importBtn: string
  exportOk: string
  importOk: string
  importNote: string
  dimTitle: string
  dimDesc: string
  dims: string[]
  dimNote: string
  removeConfirm: string
  reembedConfirm: string
  copied: string
}

const ZH: KbPageText = {
  title: '知识库',
  subtitle: '管理知识库来源、嵌入模型、检索与合并策略，并导出/导入本地知识库。',
  statusTitle: '运行状态',
  sources: '来源',
  documents: '文档',
  locations: '位置',
  chunks: '分块',
  embedded: '已嵌入',
  pending: '待嵌入',
  failed: '失败',
  statusSyncing: '正在扫描来源…',
  statusEmbedding: '正在生成嵌入…',
  statusIdle: '空闲',
  statusReady: '向量检索可用',
  statusLexical: '仅关键词检索（嵌入未就绪）',
  refreshNow: '同步索引',
  reembedAll: '重新嵌入全部',
  loading: '加载中…',
  operationFailed: '操作失败：{error}',
  profileLine: '当前嵌入配置：{provider} · {model} · {dims} 维',
  noProfile: '尚无嵌入配置',
  sourcesTitle: '知识库来源',
  sourcesDesc: '目录来源添加后会递归自动收录文件（默认行为）；相同内容按哈希去重，近似重复文档按阈值自动合并。',
  addFolder: '添加目录',
  addFile: '添加文件',
  removeSource: '移除来源',
  sourcesEmpty: '还没有知识库来源。添加一个目录或文件后，索引会自动建立。',
  docsTitle: '已收录文档',
  docsDesc: '按逻辑文档展示（同内容或自动合并的多个文件显示为一条），最多显示前 500 条。',
  docsEmpty: '暂无已收录文档。',
  merged: '已合并 {n} 个位置',
  statusOk: '正常',
  statusNameOnly: '仅文件名',
  statusError: '解析失败',
  pieces: '{chunks} 块 · 已嵌入 {embedded} · 待嵌入 {pending}',
  docCap: '内容过长，仅索引前 1,000,000 字符',
  embeddingTitle: '嵌入模型',
  embeddingDesc: '文档与查询会映射为向量用于语义检索。默认使用本地 llama.cpp 嵌入模型（无需联网）；也可配置 OpenAI 兼容的 /v1/embeddings 端点。',
  provider: '提供方式',
  providerLocal: '本地内置模型（llama.cpp）',
  providerOpenAi: 'OpenAI 兼容端点',
  localModel: '本地模型',
  installed: '已安装',
  missing: '未安装',
  download: '下载嵌入模型',
  downloading: '下载中… {percent}%',
  downloadDone: '下载完成',
  downloadFailed: '下载失败：{error}',
  embeddingAutoStart: '应用启动时自动启动嵌入模型',
  embeddingAutoStartHint: '开启后，应用打开即加载本地嵌入模型，知识库检索无需等待模型加载。',
  endpointUrl: '端点地址（含 /v1）',
  endpointKey: 'API Key（可选）',
  endpointModel: '模型名称',
  endpointDims: '向量维度',
  endpointUrlHint: '例如 http://127.0.0.1:8000/v1；使用云端端点会把文档片段发送到该服务。',
  queryPrefix: '查询前缀（可选）',
  docPrefix: '文档前缀（可选）',
  testEmbedding: '测试连接',
  testing: '测试中…',
  testOk: '连接成功：{detail}',
  testFail: '连接失败：{detail}',
  save: '保存设置',
  saved: '设置已保存，正在应用…',
  saving: '正在保存…',
  embeddingHint: '切换模型或维度后，已有向量会在下次索引时自动重新生成。',
  mergeTitle: '检索与相似合并',
  mergeDesc: '近似重复自动合并阈值作用于索引阶段；修改阈值只影响之后新索引或内容变更的文档。',
  mergeEnabled: '启用近似重复自动合并',
  mergeDocSim: '文档相似度阈值',
  mergeCoverage: '双向覆盖率阈值',
  mergeChunkSim: '块相似度阈值',
  mergeLex: '词面相似度阈值',
  minScore: '局域网扇出阈值（预留）',
  thresholdHint: '默认阈值按 qwen3-embedding-0.6b-q8 标定；更换嵌入模型后请重新调整。',
  lanTitle: '局域网共享',
  lanDesc: '同一局域网内、使用相同团队密钥且嵌入模型画像一致的节点可互相检索共享知识库：先查本地，本地相似度不足时才查询其他节点；查询只发给持有密钥的节点。',
  lanShare: '提供本机知识库给局域网节点',
  lanDiscover: '发现并查询其他节点',
  lanPort: '主机监听端口',
  lanKey: '团队密钥',
  lanKeyHint: '所有参与节点必须填写同一个密钥；它用于请求鉴权和发现包签名，不会广播明文。',
  lanPeerName: '节点显示名',
  lanSeeds: '手动种子地址（每行一个 host:port）',
  lanSeedsHint: '用于跨网段或广播被拦截时兜底，可留空。',
  lanHostRunning: '本机服务运行中：端口 {port}',
  lanHostStopped: '本机未开启共享',
  lanPeersTitle: '在线节点',
  lanPeersEmpty: '暂未发现在线节点（可确认防火墙已放行该应用的局域网访问）。',
  lanPeerCompatible: '模型一致',
  lanPeerIncompatible: '仅关键词检索',
  lanShareHint: '启用共享需要团队密钥；应用退出或关闭共享后其他节点会回退到本地检索。',
  lanFirewallHint: '若其他节点发现不了本机，请在系统防火墙中允许 EasyOffice 的专用网络访问（UDP 45991 与监听端口）。',
  lanAddresses: '本机局域网地址：{addresses}',
  lanGenerateKey: '生成随机密钥',
  dataTitle: '导出与导入',
  dataDesc: '导出为 JSON 文件（包含已索引文档正文与合并信息，不含 API Key）。导入会把文档写入新的导入目录并自动建立索引；不会覆盖已有来源目录与设置。',
  exportBtn: '导出知识库',
  importBtn: '导入知识库',
  exportOk: '已导出 {n} 篇文档到 {path}',
  importOk: '已导入 {n} 篇文档',
  importNote: '导入文档保存在用户数据目录的 kb/imported 下，并作为新的目录来源加入。',
  dimTitle: '知识库维度说明',
  dimDesc: '知识库由语料、分块、向量与排序四个层面组成：',
  dims: [
    '语料：显式添加的目录/文件来源；目录自动收录并忽略临时/锁/系统文件，星标收藏不再进入知识库。',
    '去重：字节或规范化正文相同的文件只保留一个逻辑文档 + 多个位置；改名、复制不会重复解析与嵌入。',
    '分块：按段落/句子切块，目标 600–1000 字符、重叠约 120 字符，保留标题上下文，偏移可精确回读。',
    '向量：默认模型 qwen3-embedding-0.6b-q8（1024 维、32k 上下文、last pooling）；查询与文档向量做 L2 归一化。',
    '检索：向量 cosine top-K 与 FTS5 关键词 top-K 用 RRF 融合；嵌入不可用时自动降级为关键词检索。',
    '合并：双向相似度、双向覆盖率、块相似度与词面 Jaccard 全部达标时自动合并为同一文档，保留最新版本为正文，旧版本保留为位置别名。',
  ],
  dimNote: '索引位于用户数据目录的 kb/kb-index.db，仅本机可访问；后续版本将支持局域网对等共享。',
  removeConfirm: '移除来源「{name}」？只会删除它的本地索引，不会删除源文件。',
  reembedConfirm: '清空全部向量并重新嵌入所有文档？在 CPU 上可能需要较长时间。',
  copied: '路径已复制',
}

const EN: KbPageText = {
  title: 'Knowledge base',
  subtitle: 'Manage sources, embedding model, retrieval/merge settings, and export or import your local knowledge base.',
  statusTitle: 'Status',
  sources: 'Sources',
  documents: 'Documents',
  locations: 'Locations',
  chunks: 'Chunks',
  embedded: 'Embedded',
  pending: 'Pending',
  failed: 'Failed',
  statusSyncing: 'Scanning sources…',
  statusEmbedding: 'Generating embeddings…',
  statusIdle: 'Idle',
  statusReady: 'Vector search ready',
  statusLexical: 'Keyword search only (embeddings not ready)',
  refreshNow: 'Sync index',
  reembedAll: 'Re-embed all',
  loading: 'Loading…',
  operationFailed: 'Operation failed: {error}',
  profileLine: 'Embedding: {provider} · {model} · {dims} dims',
  noProfile: 'No embedding profile yet',
  sourcesTitle: 'Sources',
  sourcesDesc: 'A folder source recursively auto-collects its files (default). Identical content is deduplicated by hash; near-duplicate documents are merged above the similarity threshold.',
  addFolder: 'Add folder',
  addFile: 'Add file',
  removeSource: 'Remove source',
  sourcesEmpty: 'No knowledge-base sources yet. Add a folder or file and the index builds automatically.',
  docsTitle: 'Indexed documents',
  docsDesc: 'Logical documents (copies or auto-merged files appear once), up to the first 500.',
  docsEmpty: 'No indexed documents yet.',
  merged: '{n} locations merged',
  statusOk: 'OK',
  statusNameOnly: 'Name only',
  statusError: 'Parse failed',
  pieces: '{chunks} chunks · {embedded} embedded · {pending} pending',
  docCap: 'Content too long; only the first 1,000,000 characters are indexed',
  embeddingTitle: 'Embedding model',
  embeddingDesc: 'Documents and queries are mapped to vectors for semantic search. Uses the built-in local llama.cpp model by default (offline); an OpenAI-compatible /v1/embeddings endpoint is also supported.',
  provider: 'Provider',
  providerLocal: 'Built-in local model (llama.cpp)',
  providerOpenAi: 'OpenAI-compatible endpoint',
  localModel: 'Local model',
  installed: 'Installed',
  missing: 'Not installed',
  download: 'Download embedding model',
  downloading: 'Downloading… {percent}%',
  downloadDone: 'Download complete',
  downloadFailed: 'Download failed: {error}',
  embeddingAutoStart: 'Start the embedding model when the app starts',
  embeddingAutoStartHint:
    'When on, the local embedding model starts as soon as the app opens, so knowledge-base search does not wait for the model to load.',
  endpointUrl: 'Endpoint URL (including /v1)',
  endpointKey: 'API key (optional)',
  endpointModel: 'Model name',
  endpointDims: 'Vector dimensions',
  endpointUrlHint: 'e.g. http://127.0.0.1:8000/v1; a cloud endpoint receives your document snippets.',
  queryPrefix: 'Query prefix (optional)',
  docPrefix: 'Document prefix (optional)',
  testEmbedding: 'Test connection',
  testing: 'Testing…',
  testOk: 'OK: {detail}',
  testFail: 'Failed: {detail}',
  save: 'Save settings',
  saved: 'Saved; applying…',
  saving: 'Saving…',
  embeddingHint: 'After changing model or dimensions, existing vectors are regenerated on the next index pass.',
  mergeTitle: 'Retrieval & near-duplicate merge',
  mergeDesc: 'Auto-merge thresholds apply at indexing time; changing them affects only newly indexed or changed documents.',
  mergeEnabled: 'Enable automatic near-duplicate merge',
  mergeDocSim: 'Document similarity threshold',
  mergeCoverage: 'Bidirectional coverage threshold',
  mergeChunkSim: 'Chunk similarity threshold',
  mergeLex: 'Lexical similarity threshold',
  minScore: 'LAN fan-out threshold (reserved)',
  thresholdHint: 'Defaults are calibrated for qwen3-embedding-0.6b-q8; recalibrate if you switch models.',
  lanTitle: 'LAN sharing',
  lanDesc: 'Nodes on the same LAN with the same team key and matching embedding profile can search each other’s shared knowledge base: local first, peers only when local similarity is weak; queries go only to nodes holding the key.',
  lanShare: 'Offer this knowledge base to LAN peers',
  lanDiscover: 'Discover and query other peers',
  lanPort: 'Host listen port',
  lanKey: 'Team key',
  lanKeyHint: 'Every participating node needs the same key; it authenticates requests and signs discovery packets and is never broadcast in plaintext.',
  lanPeerName: 'Node display name',
  lanSeeds: 'Manual seed addresses (one host:port per line)',
  lanSeedsHint: 'Fallback for cross-subnet or blocked broadcast networks; may be left empty.',
  lanHostRunning: 'Local server running on port {port}',
  lanHostStopped: 'Sharing is off on this machine',
  lanPeersTitle: 'Online peers',
  lanPeersEmpty: 'No peers discovered yet (check the firewall allows the app on the LAN).',
  lanPeerCompatible: 'model matches',
  lanPeerIncompatible: 'keyword only',
  lanShareHint: 'Sharing requires a team key; when the app quits or sharing stops, peers fall back to local search.',
  lanFirewallHint: 'If peers cannot discover this machine, allow EasyOffice on private networks in the system firewall (UDP 45991 and the listen port).',
  lanAddresses: 'This machine’s LAN addresses: {addresses}',
  lanGenerateKey: 'Generate random key',
  dataTitle: 'Export & import',
  dataDesc: 'Export writes a JSON bundle with indexed document bodies and merge metadata (no API keys). Import writes documents into a new imported folder and indexes them; existing sources and settings are not overwritten.',
  exportBtn: 'Export knowledge base',
  importBtn: 'Import knowledge base',
  exportOk: 'Exported {n} documents to {path}',
  importOk: 'Imported {n} documents',
  importNote: 'Imported documents live under kb/imported in the user-data folder and are added as a new folder source.',
  dimTitle: 'How the knowledge base works',
  dimDesc: 'The knowledge base has four layers: corpus, chunks, vectors and ranking.',
  dims: [
    'Corpus: explicit folder/file sources; folders auto-collect files and ignore temp/lock/system files. Starred favourites no longer enter the knowledge base.',
    'Dedupe: files with identical bytes or canonical text keep one logical document plus multiple locations; renames and copies do not re-parse or re-embed.',
    'Chunks: split by paragraph/sentence at 600–1000 chars with ~120 char overlap, carrying heading context and exact read offsets.',
    'Vectors: default model qwen3-embedding-0.6b-q8 (1024 dims, 32k context, last pooling); query and document vectors are L2-normalised.',
    'Retrieval: vector cosine top-K and FTS5 keyword top-K fused with RRF; falls back to keyword-only search when embeddings are unavailable.',
    'Merge: when both-way similarity, coverage, chunk similarity and lexical Jaccard all pass, documents merge into one, keeping the newest version as canonical body and older versions as location aliases.',
  ],
  dimNote: 'The index lives in kb/kb-index.db in the user-data folder and is local-only; LAN peer sharing arrives in a later version.',
  removeConfirm: 'Remove source "{name}"? This removes only its local index, not the source files.',
  reembedConfirm: 'Clear every vector and re-embed all documents? This can take a while on CPU.',
  copied: 'Path copied',
}

function fill(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) => params[key] ?? '')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function KbManagePage(): React.JSX.Element {
  const { lang } = useI18n()
  const copy = lang === 'zh' || lang === 'zh-TW' ? ZH : EN
  const [settings, setSettings] = useState<KbSettingsView | null>(null)
  const [status, setStatus] = useState<KbManageStatusView | null>(null)
  const [docs, setDocs] = useState<KbDocumentView[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const aliveRef = useRef(true)

  const loadSettings = useCallback(async () => {
    try {
      const next = await window.aiOffice.kbGetSettings()
      if (aliveRef.current && next) setSettings(next)
    } catch (error) {
      if (aliveRef.current) {
        setLoading(false)
        setNotice({
          kind: 'error',
          text: fill(copy.operationFailed, {
            error: error instanceof Error ? error.message : String(error),
          }),
        })
      }
    }
  }, [copy.operationFailed])

  const refreshStatus = useCallback(async () => {
    try {
      const nextStatus = await window.aiOffice.kbStatus()
      if (!aliveRef.current) return
      if (nextStatus) setStatus(nextStatus)
      setLoading(false)
    } catch {
      if (aliveRef.current) setLoading(false)
    }
  }, [])

  const refreshDocs = useCallback(async () => {
    try {
      const nextDocs = await window.aiOffice.kbDocuments()
      if (aliveRef.current) setDocs(nextDocs ?? [])
    } catch {
      // keep the previous list
    }
  }, [])

  const kickRefresh = (): void => {
    window.setTimeout(() => {
      void refreshStatus()
      void refreshDocs()
    }, 250)
  }

  useEffect(() => {
    aliveRef.current = true
    void loadSettings()
    void refreshStatus()
    void refreshDocs()
    const statusTimer = setInterval(() => void refreshStatus(), 900)
    const docsTimer = setInterval(() => void refreshDocs(), 4000)
    return () => {
      aliveRef.current = false
      clearInterval(statusTimer)
      clearInterval(docsTimer)
    }
  }, [loadSettings, refreshStatus, refreshDocs])

  const fail = (error: unknown): void => {
    setNotice({
      kind: 'error',
      text: fill(copy.operationFailed, { error: error instanceof Error ? error.message : String(error) }),
    })
  }

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(key)
    try {
      await action()
    } catch (error) {
      fail(error)
    } finally {
      setBusy('')
    }
  }

  const patchEmbedding = (patch: Partial<KbEmbeddingConfigView>): void => {
    setSettings((prev) => (prev ? { ...prev, embedding: { ...prev.embedding, ...patch } } : prev))
  }
  const patchMerge = (patch: Partial<KbMergeConfigView>): void => {
    setSettings((prev) => (prev ? { ...prev, merge: { ...prev.merge, ...patch } } : prev))
  }
  const numberField = (
    value: number,
    apply: (next: number) => void,
    opts: { min?: number; max?: number; step?: number } = {},
  ): React.JSX.Element => (
    <input
      className="kb-manage-input kb-manage-number"
      type="number"
      value={Number.isFinite(value) ? value : 0}
      min={opts.min}
      max={opts.max}
      step={opts.step ?? 0.01}
      onChange={(event) => {
        const next = Number(event.target.value)
        if (Number.isFinite(next)) apply(next)
      }}
    />
  )

  const saveSettings = (): void => {
    if (!settings) return
    void run('save', async () => {
      const next = await window.aiOffice.kbSetSettings({
        embedding: settings.embedding,
        merge: settings.merge,
        minScore: settings.minScore,
        share: settings.share,
        discover: settings.discover,
        port: settings.port,
        key: settings.key,
        peerName: settings.peerName,
        seeds: settings.seeds,
      })
      if (next) setSettings(next)
      setNotice({ kind: 'ok', text: copy.saved })
      kickRefresh()
    })
  }

  const addSource = (kind: 'folder' | 'file'): void => {
    void run('add-' + kind, async () => {
      const result = await window.aiOffice.kbAddSource(kind)
      if (result.canceled) return
      if (result.ok) {
        setNotice({ kind: 'ok', text: copy.saved })
        await loadSettings()
        kickRefresh()
      } else {
        setNotice({
          kind: 'error',
          text: fill(copy.operationFailed, { error: result.error ?? 'unknown error' }),
        })
      }
    })
  }

  const removeSource = (id: string, path: string): void => {
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
    if (!window.confirm(fill(copy.removeConfirm, { name }))) return
    void run('remove-' + id, async () => {
      const next = await window.aiOffice.kbRemoveSource(id)
      if (next) setSettings(next)
      kickRefresh()
    })
  }

  const testEmbedding = (): void => {
    void run('test', async () => {
      setTestResult(null)
      const result = await window.aiOffice.kbTestEmbedding()
      setTestResult({
        ok: result.ok,
        text: result.ok
          ? fill(copy.testOk, { detail: result.detail })
          : fill(copy.testFail, { detail: result.detail }),
      })
    })
  }

  const installModel = (): void => {
    void run('install', async () => {
      const result = await window.aiOffice.kbInstallEmbeddingModel()
      if (result.ok) setNotice({ kind: 'ok', text: copy.downloadDone })
      else if (!result.canceled) {
        setNotice({
          kind: 'error',
          text: fill(copy.downloadFailed, { error: result.error ?? 'unknown error' }),
        })
      }
      kickRefresh()
    })
  }

  const refreshIndex = (): void => {
    void run('refresh', async () => {
      await window.aiOffice.kbRefreshIndex()
      kickRefresh()
    })
  }

  const reembedAll = (): void => {
    if (!window.confirm(copy.reembedConfirm)) return
    void run('reembed', async () => {
      await window.aiOffice.kbReembedAll()
      kickRefresh()
    })
  }

  const exportKb = (): void => {
    void run('export', async () => {
      const result = await window.aiOffice.kbExport()
      if (result.canceled) return
      if (result.ok) {
        setNotice({
          kind: 'ok',
          text: fill(copy.exportOk, {
            n: String(result.documents ?? 0),
            path: result.path ?? '',
          }),
        })
      } else {
        fail(result.error ?? 'unknown error')
      }
    })
  }

  const importKb = (): void => {
    void run('import', async () => {
      const result = await window.aiOffice.kbImport()
      if (result.canceled) return
      if (result.ok) {
        setNotice({
          kind: 'ok',
          text:
            fill(copy.importOk, { n: String(result.imported ?? 0) }) +
            (result.error ? ' · ' + result.error : ''),
        })
        await loadSettings()
        kickRefresh()
      } else {
        fail(result.error ?? 'unknown error')
      }
    })
  }

  if (loading || !settings) {
    return (
      <main className="kb-manage-page">
        {notice ? (
          <div className={'kb-manage-notice ' + (notice.kind === 'error' ? 'error' : 'ok')} role="status">
            {notice.text}
          </div>
        ) : (
          <p className="kb-manage-empty">{copy.loading}</p>
        )}
      </main>
    )
  }

  const embedding = settings.embedding
  const percent =
    status?.download && status.download.total && status.download.total > 0
      ? Math.min(100, Math.round((status.download.received ?? 0) / status.download.total * 100))
      : 0

  return (
    <main className="kb-manage-page">
      <header className="kb-manage-head">
        <div>
          <h1 className="kb-manage-title">{copy.title}</h1>
          <p className="kb-manage-sub">{copy.subtitle}</p>
        </div>
        <div className="kb-manage-head-actions">
          <button
            type="button"
            className="kb-manage-btn"
            disabled={Boolean(busy)}
            onClick={refreshIndex}
          >
            {copy.refreshNow}
          </button>
          <button
            type="button"
            className="kb-manage-btn"
            disabled={Boolean(busy)}
            onClick={reembedAll}
          >
            {copy.reembedAll}
          </button>
        </div>
      </header>

      {notice && (
        <div className={'kb-manage-notice ' + (notice.kind === 'error' ? 'error' : 'ok')} role="status">
          {notice.text}
        </div>
      )}

      <section className="kb-manage-card">
        <h2>{copy.statusTitle}</h2>
        <div className="kb-manage-stats">
          <div><span>{copy.sources}</span><b>{settings.sources.length}</b></div>
          <div><span>{copy.documents}</span><b>{status?.counts.docs ?? 0}</b></div>
          <div><span>{copy.locations}</span><b>{status?.counts.locations ?? 0}</b></div>
          <div><span>{copy.chunks}</span><b>{status?.counts.chunks ?? 0}</b></div>
          <div><span>{copy.embedded}</span><b>{status?.counts.embedded ?? 0}</b></div>
          <div><span>{copy.pending}</span><b>{status?.counts.pending ?? 0}</b></div>
          <div><span>{copy.failed}</span><b>{status?.counts.failed ?? 0}</b></div>
        </div>
        <p className="kb-manage-line">
          {status?.syncing
            ? copy.statusSyncing
            : status?.embedding
              ? copy.statusEmbedding
              : status?.embeddingState === 'ready'
                ? copy.statusReady
                : status?.embeddingState === 'lexical-only'
                  ? copy.statusLexical
                  : copy.statusIdle}
        </p>
        <p className="kb-manage-line">
          {status?.profile
            ? fill(copy.profileLine, {
                provider: status.profile.provider,
                model: status.profile.modelId,
                dims: String(status.profile.dims),
              })
            : copy.noProfile}
        </p>
        {status?.lastError && (
          <p className="kb-manage-line kb-manage-error">{status.lastError}</p>
        )}
      </section>

      <section className="kb-manage-card">
        <h2>{copy.sourcesTitle}</h2>
        <p className="kb-manage-desc">{copy.sourcesDesc}</p>
        <div className="kb-manage-actions">
          <button
            type="button"
            className="kb-manage-btn primary"
            disabled={Boolean(busy)}
            onClick={() => addSource('folder')}
          >
            {copy.addFolder}
          </button>
          <button
            type="button"
            className="kb-manage-btn"
            disabled={Boolean(busy)}
            onClick={() => addSource('file')}
          >
            {copy.addFile}
          </button>
        </div>
        {settings.sources.length === 0 ? (
          <p className="kb-manage-empty">{copy.sourcesEmpty}</p>
        ) : (
          <ul className="kb-manage-source-list">
            {settings.sources.map((source) => (
              <li key={source.id} className="kb-manage-source-row">
                <span className="kb-manage-badge">{source.kind === 'folder' ? '目录' : '文件'}</span>
                <span className="kb-manage-path" title={source.path}>{source.path}</span>
                <button
                  type="button"
                  className="kb-manage-btn small danger"
                  disabled={Boolean(busy)}
                  onClick={() => removeSource(source.id, source.path)}
                >
                  {copy.removeSource}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="kb-manage-card">
        <h2>{copy.embeddingTitle}</h2>
        <p className="kb-manage-desc">{copy.embeddingDesc}</p>
        <div className="kb-manage-form">
          <label className="kb-manage-field">
            <span>{copy.provider}</span>
            <select
              className="kb-manage-input"
              value={embedding.provider}
              onChange={(event) =>
                patchEmbedding({ provider: event.target.value as KbEmbeddingConfigView['provider'] })
              }
            >
              <option value="local-llama">{copy.providerLocal}</option>
              <option value="openai-compatible">{copy.providerOpenAi}</option>
            </select>
          </label>
          {embedding.provider === 'local-llama' ? (
            <div className="kb-manage-local">
              <div className="kb-manage-line">
                {copy.localModel}: <b>{status?.model.label ?? embedding.localModelId}</b>
                {' · '}
                {status?.model.dims ?? embedding.dims} dims
                {' · '}
                {status?.model.installed ? copy.installed : copy.missing}
              </div>
              {!status?.model.installed && (
                <button
                  type="button"
                  className="kb-manage-btn primary"
                  disabled={Boolean(busy) || Boolean(status?.download?.active)}
                  onClick={installModel}
                >
                  {status?.download?.active ? copy.downloading.replace('{percent}', String(percent)) : copy.download}
                </button>
              )}
              {status?.download?.active && (
                <div className="kb-manage-progress" aria-label={copy.downloading}>
                  <div className="kb-manage-progress-fill" style={{ width: percent + '%' }} />
                </div>
              )}
              {status?.download && !status.download.active && status.download.phase === 'error' && (
                <div className="kb-manage-line kb-manage-error">
                  {fill(copy.downloadFailed, { error: status.download.error ?? 'unknown' })}
                </div>
              )}
              <label className="kb-manage-check">
                <input
                  type="checkbox"
                  checked={embedding.autoStart === true}
                  onChange={(event) => patchEmbedding({ autoStart: event.target.checked })}
                />
                <span>{copy.embeddingAutoStart}</span>
              </label>
              <p className="kb-manage-hint">{copy.embeddingAutoStartHint}</p>
            </div>
          ) : (
            <div className="kb-manage-grid2">
              <label className="kb-manage-field">
                <span>{copy.endpointUrl}</span>
                <input
                  className="kb-manage-input"
                  type="url"
                  value={embedding.baseUrl}
                  placeholder="http://127.0.0.1:8000/v1"
                  onChange={(event) => patchEmbedding({ baseUrl: event.target.value })}
                />
              </label>
              <label className="kb-manage-field">
                <span>{copy.endpointKey}</span>
                <input
                  className="kb-manage-input"
                  type="password"
                  value={embedding.apiKey}
                  onChange={(event) => patchEmbedding({ apiKey: event.target.value })}
                />
              </label>
              <label className="kb-manage-field">
                <span>{copy.endpointModel}</span>
                <input
                  className="kb-manage-input"
                  type="text"
                  value={embedding.model}
                  onChange={(event) => patchEmbedding({ model: event.target.value })}
                />
              </label>
              <label className="kb-manage-field">
                <span>{copy.endpointDims}</span>
                {numberField(embedding.dims, (next) => patchEmbedding({ dims: next }), {
                  min: 32,
                  max: 4096,
                  step: 1,
                })}
              </label>
              <label className="kb-manage-field">
                <span>{copy.queryPrefix}</span>
                <input
                  className="kb-manage-input"
                  type="text"
                  value={embedding.queryPrefix}
                  onChange={(event) => patchEmbedding({ queryPrefix: event.target.value })}
                />
              </label>
              <label className="kb-manage-field">
                <span>{copy.docPrefix}</span>
                <input
                  className="kb-manage-input"
                  type="text"
                  value={embedding.docPrefix}
                  onChange={(event) => patchEmbedding({ docPrefix: event.target.value })}
                />
              </label>
            </div>
          )}
          {embedding.provider === 'openai-compatible' && (
            <p className="kb-manage-hint">{copy.endpointUrlHint}</p>
          )}
          <p className="kb-manage-hint">{copy.embeddingHint}</p>
          <div className="kb-manage-actions">
            <button
              type="button"
              className="kb-manage-btn primary"
              disabled={Boolean(busy)}
              onClick={saveSettings}
            >
              {copy.save}
            </button>
            <button
              type="button"
              className="kb-manage-btn"
              disabled={Boolean(busy)}
              onClick={testEmbedding}
            >
              {busy === 'test' ? copy.testing : copy.testEmbedding}
            </button>
            {busy === 'save' && <span className="kb-manage-hint">{copy.saving}</span>}
          </div>
          {testResult && (
            <p className={'kb-manage-line ' + (testResult.ok ? 'kb-manage-ok' : 'kb-manage-error')}>
              {testResult.text}
            </p>
          )}
        </div>
      </section>

      <section className="kb-manage-card">
        <h2>{copy.mergeTitle}</h2>
        <p className="kb-manage-desc">{copy.mergeDesc}</p>
        <div className="kb-manage-form">
          <label className="kb-manage-check">
            <input
              type="checkbox"
              checked={settings.merge.enabled}
              onChange={(event) => patchMerge({ enabled: event.target.checked })}
            />
            <span>{copy.mergeEnabled}</span>
          </label>
          <div className="kb-manage-grid2">
            <label className="kb-manage-field">
              <span>{copy.mergeDocSim}</span>
              {numberField(settings.merge.docSimThreshold, (next) => patchMerge({ docSimThreshold: next }))}
            </label>
            <label className="kb-manage-field">
              <span>{copy.mergeCoverage}</span>
              {numberField(settings.merge.coverageThreshold, (next) => patchMerge({ coverageThreshold: next }))}
            </label>
            <label className="kb-manage-field">
              <span>{copy.mergeChunkSim}</span>
              {numberField(settings.merge.chunkSimThreshold, (next) => patchMerge({ chunkSimThreshold: next }))}
            </label>
            <label className="kb-manage-field">
              <span>{copy.mergeLex}</span>
              {numberField(settings.merge.lexThreshold, (next) => patchMerge({ lexThreshold: next }))}
            </label>
            <label className="kb-manage-field">
              <span>{copy.minScore}</span>
              {numberField(settings.minScore, (next) =>
                setSettings((prev) => (prev ? { ...prev, minScore: next } : prev)),
              { min: -1, max: 1 })}
            </label>
          </div>
          <p className="kb-manage-hint">{copy.thresholdHint}</p>
          <div className="kb-manage-actions">
            <button
              type="button"
              className="kb-manage-btn primary"
              disabled={Boolean(busy)}
              onClick={saveSettings}
            >
              {copy.save}
            </button>
          </div>
        </div>
      </section>

      <section className="kb-manage-card">
        <h2>{copy.docsTitle}</h2>
        <p className="kb-manage-desc">{copy.docsDesc}</p>
        {docs.length === 0 ? (
          <p className="kb-manage-empty">{copy.docsEmpty}</p>
        ) : (
          <ul className="kb-manage-doc-list">
            {docs.map((doc) => {
              const canonical = doc.locations.find((loc) => loc.canonical) ?? doc.locations[0]
              const merged = doc.locations.length > 1
              const mergedBySimilarity = doc.locations.some((loc) => loc.mergeSimilarity != null)
              return (
                <li key={doc.docId} className="kb-manage-doc-row">
                  <div className="kb-manage-doc-main">
                    <b>{canonical?.name ?? doc.docId}</b>
                    {canonical?.folder && <span className="kb-manage-muted"> · {canonical.folder}</span>}
                    {merged && (
                      <span className="kb-manage-badge">
                        {fill(copy.merged, { n: String(doc.locations.length) }) + (mergedBySimilarity ? ' · auto' : '')}
                      </span>
                    )}
                    <span className={'kb-manage-status status-' + doc.status}>
                      {doc.status === 'ok' ? copy.statusOk : doc.status === 'name-only' ? copy.statusNameOnly : copy.statusError}
                    </span>
                  </div>
                  <div className="kb-manage-doc-meta">
                    {fill(copy.pieces, {
                      chunks: String(doc.chunks),
                      embedded: String(doc.embedded),
                      pending: String(doc.pending),
                    })}
                    {doc.failed > 0 ? ' · ' + copy.failed + ' ' + doc.failed : ''}
                    {canonical ? ' · ' + formatBytes(canonical.sizeBytes) : ''}
                    {doc.truncated && <span className="kb-manage-error"> · {copy.docCap}</span>}
                  </div>
                  {merged && (
                    <div className="kb-manage-doc-locations">
                      {doc.locations.map((loc) => (
                        <span key={loc.relPath} title={loc.relPath}>
                          {loc.relPath}
                          {loc.canonical ? ' ★' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="kb-manage-card">
        <h2>{copy.lanTitle}</h2>
        <p className="kb-manage-desc">{copy.lanDesc}</p>
        <div className="kb-manage-form">
          <div className="kb-manage-lan-checks">
            <label className="kb-manage-check">
              <input
                type="checkbox"
                checked={settings.share}
                onChange={(event) =>
                  setSettings((prev) => (prev ? { ...prev, share: event.target.checked } : prev))
                }
              />
              <span>{copy.lanShare}</span>
            </label>
            <label className="kb-manage-check">
              <input
                type="checkbox"
                checked={settings.discover}
                onChange={(event) =>
                  setSettings((prev) => (prev ? { ...prev, discover: event.target.checked } : prev))
                }
              />
              <span>{copy.lanDiscover}</span>
            </label>
          </div>
          <div className="kb-manage-grid2">
            <label className="kb-manage-field">
              <span>{copy.lanPort}</span>
              {numberField(
                settings.port,
                (next) => setSettings((prev) => (prev ? { ...prev, port: next } : prev)),
                { min: 1024, max: 65535, step: 1 },
              )}
            </label>
            <label className="kb-manage-field">
              <span>{copy.lanPeerName}</span>
              <input
                className="kb-manage-input"
                type="text"
                value={settings.peerName}
                onChange={(event) =>
                  setSettings((prev) => (prev ? { ...prev, peerName: event.target.value } : prev))
                }
              />
            </label>
            <label className="kb-manage-field">
              <span>{copy.lanKey}</span>
              <input
                className="kb-manage-input"
                type="password"
                value={settings.key}
                autoComplete="new-password"
                onChange={(event) =>
                  setSettings((prev) => (prev ? { ...prev, key: event.target.value } : prev))
                }
              />
            </label>
            <label className="kb-manage-field">
              <span>{copy.lanSeeds}</span>
              <textarea
                className="kb-manage-input kb-manage-textarea"
                rows={2}
                value={settings.seeds.join('\n')}
                onChange={(event) =>
                  setSettings((prev) =>
                    prev
                      ? {
                          ...prev,
                          seeds: event.target.value
                            .split(/[\n,]+/)
                            .map((seed) => seed.trim())
                            .filter(Boolean),
                        }
                      : prev,
                  )
                }
              />
            </label>
          </div>
          <p className="kb-manage-hint">{copy.lanKeyHint}</p>
          <p className="kb-manage-hint">{copy.lanSeedsHint}</p>
          <p className="kb-manage-hint">{copy.lanShareHint}</p>
          <p className="kb-manage-hint">{copy.lanFirewallHint}</p>
          {status && status.addresses.length > 0 && status.hostPort && (
            <p className="kb-manage-line">
              {fill(copy.lanAddresses, {
                addresses: status.addresses.map((ip) => ip + ':' + status.hostPort).join(', '),
              })}
            </p>
          )}
          <div className="kb-manage-actions">
            <button
              type="button"
              className="kb-manage-btn primary"
              disabled={Boolean(busy)}
              onClick={saveSettings}
            >
              {copy.save}
            </button>
            <button
              type="button"
              className="kb-manage-btn"
              disabled={Boolean(busy)}
              onClick={() => {
                const bytes = new Uint8Array(24)
                window.crypto.getRandomValues(bytes)
                const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
                setSettings((prev) => (prev ? { ...prev, key } : prev))
              }}
            >
              {copy.lanGenerateKey}
            </button>
            <span className="kb-manage-line">
              {status?.sharing && status.hostPort
                ? fill(copy.lanHostRunning, { port: String(status.hostPort) })
                : copy.lanHostStopped}
            </span>
          </div>
          {status?.hostError && <p className="kb-manage-line kb-manage-error">{status.hostError}</p>}
          <h3 className="kb-manage-subhead">{copy.lanPeersTitle}</h3>
          {!status || status.peers.length === 0 ? (
            <p className="kb-manage-empty">{copy.lanPeersEmpty}</p>
          ) : (
            <ul className="kb-manage-source-list">
              {status.peers.map((peer) => (
                <li key={peer.peerId} className="kb-manage-source-row">
                  <div className="kb-manage-peer-main">
                    <b>{peer.name}</b>
                    <span className="kb-manage-muted"> · {peer.address}:{peer.port}</span>
                    <span className="kb-manage-muted">
                      {' · '}
                      {peer.docs} docs · {peer.chunks} chunks · {peer.embedded} embedded
                    </span>
                    {peer.embed && (
                      <span className="kb-manage-muted">
                        {' · '}
                        {peer.embed.modelId} ({peer.embed.dims}d)
                      </span>
                    )}
                  </div>
                  <span className={'kb-manage-status ' + (peer.compatible ? 'status-ok' : 'status-name-only')}>
                    {peer.compatible ? copy.lanPeerCompatible : copy.lanPeerIncompatible}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="kb-manage-card">
        <h2>{copy.dataTitle}</h2>
        <p className="kb-manage-desc">{copy.dataDesc}</p>
        <div className="kb-manage-actions">
          <button
            type="button"
            className="kb-manage-btn"
            disabled={Boolean(busy)}
            onClick={exportKb}
          >
            {copy.exportBtn}
          </button>
          <button
            type="button"
            className="kb-manage-btn"
            disabled={Boolean(busy)}
            onClick={importKb}
          >
            {copy.importBtn}
          </button>
        </div>
        <p className="kb-manage-hint">{copy.importNote}</p>
      </section>

      <section className="kb-manage-card">
        <h2>{copy.dimTitle}</h2>
        <p className="kb-manage-desc">{copy.dimDesc}</p>
        <ul className="kb-manage-dim-list">
          {copy.dims.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="kb-manage-hint">{copy.dimNote}</p>
      </section>
    </main>
  )
}


export default KbManagePage
