# 局域网共享知识库架构 v2（P2P + 向量检索，废除星标语料）

> 状态：架构评审稿（只写方案，不写代码）。取代 v1（星标 + 整文件 FTS）。
> 关联：[lan-workspace-plan.md](./lan-workspace-plan.md)、现有 `knowledge-base.ts` / `file-index/*`、本地模型 `local-models/*`、`local-models/lan-share.ts`。

## 1. 一句话结论

知识库不再以「星标文件」为语料，改为用户显式添加的**知识库来源（目录/文件）**；每个终端本地建立 **块级嵌入索引**（向量 + 保留 FTS 作为混合检索与降级），检索时先查本地，本地相似度不足时通过现有局域网 UDP 广播发现其他在线节点、点对点 HTTP 查询对方的共享知识库。仍是 P2P 对等架构：无独立主机/服务器进程，v1 只读、不做多跳转发。

## 2. 目标与非目标

### 目标

- 以语义检索为主：用户按意思提问（同义改写、中英混合、口语化）能召回相关文档片段，不再要求字面命中。
- 废除星标作为知识库语料：知识库来源 = 显式添加的目录/文件，带排除规则、索引进度与移除。
- 局域网内 2–10+ 个 EasyOffice 终端互相共享、检索对方的知识库；无独立服务进程；某个节点退出后其余节点照常工作并回退本地。
- 复用现有资产：`parseFileToText`、FTS5/分词器、`FolderWatcher`、抽取 worker、`local-models` 的 llama.cpp 运行时与 GGUF 目录、UDP 45991 局域网发现、`knowledge-base-skill` 与各 AI 面板。
- 隐私优先：嵌入默认在本机计算；共享范围仅限显式来源；个人文件不会因「收藏/星标」被意外共享。

### 非目标（v1 明确不做）

- 不做独立主机/服务端安装包、headless 守护进程、账号体系、互联网暴露。
- 不做向量专用数据库扩展（sqlite-vec/HNSW）——先做暴力余弦，达到语料上限时再升级（见 §9.4）。
- 不做客户端写入共享库、文件级协同编辑、版本历史、级联转发（>1 跳）。
- 不做 mDNS、TLS/设备证书（沿用局域网团队密钥，传输层升级路径见 §13）。
- 不保留「星标文件即知识库」语义；Home 的星标收藏功能可保留为普通收藏，但不再进入知识库。

## 3. 现状与复用清单

| 已有能力 | 位置 | 本架构怎么用 |
|---|---|---|
| 文件解析 | `@easyoffice/file-parse` 的 `parseFileToText` | 来源抽取，上限沿用 64MB / 正文 1,000,000 字符 |
| FTS5 与 CJK 双流分词 | `file-index/store.ts`、`tokenize.ts`、`snippet.ts` | 共享库块级 FTS，用于混合检索/精确词命中/向量不可用时降级 |
| 增量扫描与 worker 抽取 | `file-index/indexer.ts`、`folder-tree.ts` `FolderWatcher`、`extract.ts` | 知识库来源扫描、增量 diff、串行后台抽取（堆上限/超时/空闲回收复用） |
| 本地模型管理 | `packages/local-models/*`、`apps/shell/src/main/local-models/runtime.ts`（llama-server 启停/端口/内存检查/下载/硬件探测） | 首选嵌入后端：给本地模型加 `embedding` 角色并复用 llama.cpp 运行时；需 M0 验证 |
| 已有 ONNX 运行时 | `onnxruntime-node`（shell 依赖，`cutout-worker.ts` 有 worker 加载先例） | llama.cpp 嵌入不可行时的备选后端（ONNX 模型 + worker） |
| 局域网 UDP 发现 | `local-models/lan-share.ts`（UDP 45991、instanceId、广播地址、TTL、公告校验） | 复用同一通道，公告增加 `kb` 块（含嵌入模型画像）；不新开 UDP 端口 |
| 面板与 skill | `KbAskPanel.tsx`、各 app `AiPanel.tsx`、`packages/agent-core/src/knowledge-base-skill.ts` | 保持 `kbList/kbSearch/kbRead` 桥接，内部换成新知识库聚合器；提示词与文案相应改写 |
| 星标/最近存储 | `starred.json`（docs-main）、`file-index.db` | 保留 Home 收藏/搜索功能不动，**知识库不再读取** |

## 4. 总体架构

```
┌──────────────── 终端 A（知识库开启共享）──────────────────────────────────┐
│ shell main                                                                  │
│                                                                            │
│  来源（目录/文件，可排除）                                                    │
│      │ 扫描/抽取/切块                                                         │
│      ▼                                                                       │
│  ┌────────────────────┐   待嵌入块队列        ┌─────────────────────────┐    │
│  │ kb-index.db         │◄──────────────────────│ Embedding Provider       │    │
│  │ documents/chunks    │  批量 embed → 归一化   │ 本地 llama-server(embedding│    │
│  │ chunk_vectors(BLOB) │                       │ /v1/embeddings)           │    │
│  │ chunk_fts(FTS5)     │                       │ 或 OpenAI 兼容 endpoint    │    │
│  └─────────┬──────────┘                       └─────────────────────────┘    │
│            │ 向量 topK + FTS topK 融合                                        │
│            ▼                                                                 │
│  ┌───────────────────────────────┐      ┌──────────────────────────────┐    │
│  │ 本地检索 / 聚合 Provider        │◄────►│ kb-host  /kb/v1 (token)       │    │
│  │ 本地相似度不足 → LAN 扇出       │HTTP  │ 只读：info/search/text/content │    │
│  │ RRF 融合 / 去重 / 引用          │      └──────────────────────────────┘    │
│  └───────────────┬───────────────┘                                           │
│                  │                                   ┌────────────────────┐  │
│                  └──────────────────────────────────►│ kb-discovery        │  │
│                                                      │ UDP 45991 复用      │  │
│                                                      └────────────────────┘  │
│  ┌───────────────────┐                                                       │
│  │ kb-cache 远程文件  │  userData/kb-cache/<peerId>/<docId>/<name>             │
│  └───────────────────┘                                                       │
└──────────────────────────────────────────────────────────────────────────────┘
```

与 v1 的关键差别：

1. 语料从「星标文件」变为「知识库来源（目录/文件）」，每个终端一个本地 KB，`share` 打开后整个本地 KB 对同密钥节点可见。
2. 检索核心从整文件 FTS 变为 **块级向量检索 + FTS 混合**；FTS 保留，但主排序来自向量相似度。
3. 嵌入模型画像（modelId/dims/revision）成为跨节点兼容的契约；不同模型节点可降级为纯关键词检索。
4. 查询向量由**提问方客户端**计算并随搜索请求发送，被查询节点无需在查询时运行嵌入模型（索引时仍需要）。

## 5. 语料来源：显式知识库来源（废除星标）

### 5.1 来源类型

```ts
interface KbSource {
  id: string                // uuid
  kind: 'folder' | 'file'
  path: string              // 绝对路径
  excludedFolders?: string[] // 仅 folder 来源
  addedAt: number
}
```

- 设置页添加目录（递归）或单个文件；一个终端可加多个来源。
- 每个来源内的文件进入 `kb-index.db`；移除来源时删除对应文档、块、向量与缓存条目。
- 文件改动由 `FolderWatcher` 防抖增量更新；单个文件来源同样监视其所在目录或定期 `refreshIfStale`。
- 支持的格式与解析能力沿用现有 `parseFileToText`；不支持/超限文件记为 `name-only`/`error`，不进入向量索引。
- 旧星标文件不再自动进入知识库。若需要迁移，设置页提供一次性的“把现有星标文件加入知识库来源”按钮（逐个文件或按目录归并），由用户确认，不静默导入。

### 5.2 共享边界

| 内容 | 是否可被局域网节点访问 |
|---|---|
| 来源目录/文件内的文档（`share=true`） | 可查询、可读文本、可按需下载原文件 |
| 来源外文件、星标/最近文件列表、`file-index.db` | **否** |
| 本机绝对路径、来源配置、模型配置文件 | **否**（API 只暴露 `docId` 与展示用名称/目录名） |

### 5.3 自动加入机制

- **目录来源是主路径**：用户只需添加一次目录（递归），之后新增/修改/移动进来的文件由 `FolderWatcher` 防抖自动入队，启动时做一次增量扫描，`refreshIfStale` 兜底。新子目录自动纳入；不需要逐个文件手动添加。
- **自动忽略噪声文件**：临时/锁文件（`~$*`、`*.tmp`、`*.temp`、`.~lock.*`）、系统文件（`.DS_Store`、`Thumbs.db`、`desktop.ini`）、隐藏/系统属性文件与用户配置的排除目录不进入索引；避免 Office 保存时的原子写临时文件和锁文件造成误收录或重复事件。
- **可选“保存时自动收录”**（设置开关，默认关）：EasyOffice 内保存/新建的文档在落盘后自动加入本地知识库（挂到受管的自动来源，实现可挂在现有保存/最近文件记录钩子上，如 `recordRecentFile`）；同一路径只保留一条来源，关闭开关不删除已有来源。
- **局域网自动加入**：同团队密钥的 peer 一旦被发现，其共享知识库自动变成可查询来源（无需手工添加每台机器/每个文件）；对端下线自动退出可用集合。
- **保存/编辑不重复嵌入**：文件保存后若 `mtime` 变了但字节/正文哈希未变（如仅改元数据或重新保存同一内容），只更新位置信息，不重建块、不重新嵌入。

### 5.4 来源防重复（配置层）

- 添加来源时先做规范化：转绝对路径、解析符号链接/Windows junction、Windows 下大小写不敏感比较、去掉末尾分隔符。
- **覆盖检查**：若新目录位于已有目录来源内（或反之），已覆盖的部分不重复建来源；被目录来源覆盖的单文件直接忽略并提示；已有单文件来源与新目录来源重叠时合并为目录来源。
- 排除目录在来源去重之后再检查，避免“加了排除又重复加子目录”绕过。
- 来源以 uuid 标识；相同路径重复添加幂等返回已有项。移除来源只删索引/缓存，不删用户文件；若目录来源移除后，其下文件若同时被单文件来源引用则继续保留文档。

## 6. 嵌入层（Embedding Layer）

### 6.1 Provider 抽象

```ts
interface EmbeddingProfile {
  provider: 'local-llama' | 'openai-compatible'
  modelId: string           // 例如本地模型目录 id 或 endpoint 的 model 名
  revision: string          // 本地模型文件哈希/provided revision；endpoint 用 modelId+用户自定义标签
  dims: number              // 向量维度（<=4096）
  maxTokens: number
  queryPrefix?: string      // 模型要求的查询前缀（E5/BGE 等）
  docPrefix?: string
}

interface EmbeddingProvider {
  readonly profile: EmbeddingProfile
  /** 返回按行对应、已 L2 归一化的 Float32Array；失败必须抛错 */
  embed(texts: string[], kind: 'query' | 'doc', signal?: AbortSignal): Promise<Float32Array[]>
}
```

### 6.2 后端选择

| 优先级 | 后端 | 实现方式 | 适用 |
|---|---|---|---|
| **默认目标** | 内置本地 GGUF 嵌入模型 (`local-llama`) | 扩展 `packages/local-models`：新增 `ModelKind`/`role: 'embedding'` 目录项（合集需按目录规程核验 repo/文件/sha256/license）；扩展 `runtime.ts` 的 `StartOptions.role` 与 `serverArgs()`（`--embedding`、`--pooling <mean|last|cls>`、按模型上下文设 `-c`）；等待 `/v1/models` 就绪后调用本地 `http://127.0.0.1:<port>/v1/embeddings`；嵌入槽位独立于 chat/decision 槽位，支持内存守护/自动启停 | 普通用户开箱可用，无需另装服务 |
| 兼容后端 | OpenAI 兼容 `/v1/embeddings` 端点 (`openai-compatible`) | 复用现有 custom endpoint 的 URL/key 组成与校验逻辑（`ai-provider` / `url-compose`）；地址可为本机其他运行时、局域网内同事共享的嵌入端点或云端（云端必须显式确认隐私风险） | 用户已自建嵌入服务，或 M0 验证 llama.cpp 不支持嵌入时的落地路径 |
| 备选（M0 判定） | `onnxruntime-node` + ONNX 模型 worker | 复用已打包的 onnxruntime-node（`cutout-worker.ts` 模式），**需要**额外内置 ONNX 模型与 JS tokenizer，打包体积/许可/多语言质量都要重新核验 | 只有前两者不可行时才做 |

**M0 必须先验证**（决定默认后端）：

- 项目随包的 llama.cpp 运行时是否支持 `--embedding`/`--pooling` 与 `/v1/embeddings`，输出维度与归一化；不支持则退回 ONNX 或强制 OpenAI 兼容端点。
- 选择并基准一个小型多语言（中英为主）嵌入模型：0.3–1.5GB、512–1024 维、CPU 可接受延迟；在 `packages/local-models` 目录规程下落一条带 sha256 的真实条目（不臆造 repo/文件/digest），记录上下文长度、前缀要求、质量与速度。
- 不在架构文档中写死模型 id；M0 产出 `EmbeddingProfile` 与基准数据后再定默认项。

### 6.3 归一化与缓存

- 文档与查询向量都在写入/返回前做 L2 归一化（零向量丢弃并记错误），相似度即点积 = 余弦。
- 查询向量缓存：按 `modelId|kind|text` 做小 LRU（如 64 条）+ in-flight 合并，减少重复提问的嵌入延迟。
- 文档块嵌入缓存：按 `(modelId, chunk_text_hash)` 复用已有向量（重复文件/复制粘贴内容不重复嵌入）；缓存表 `embedding_cache` 可随模型切换清理。

### 6.4 模型切换与版本

- `meta` 保存当前 `embedding_profile` 与 `chunker_version`；任一变化时：清空 `chunk_vectors`、把全部块标记 `embed_status='pending'`、后台重嵌入；`documents/chunks/chunk_fts` 保留，重嵌入期间 FTS 仍可搜索。
- 模型未就绪/嵌入端点不可用：知识库进入 `lexical-only` 状态并在 UI/工具结果中可见，不阻塞文档索引与关键词检索。

## 7. 数据模型（`userData/kb/kb-index.db`，WAL）

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- schema_version, chunker_version, tokenizer_version, embedding_profile(JSON)

-- 逻辑文档 = 一份知识内容；同一内容/近似重复文档合并为一行 documents + 多条 doc_locations
CREATE TABLE documents (
  id TEXT PRIMARY KEY,          -- 稳定 docId：首次创建取 'd-'+sha256(content_key) 前 16 位；合并/版本更新保持 id 不变
  content_key TEXT NOT NULL UNIQUE, -- 当前 canonical 内容：ok 文档 't:'+规范化正文 sha256；name-only/error 'b:'+原始字节 sha256
  content_hash TEXT NOT NULL,   -- 规范化正文 sha256（name-only 时为 ''）；跨节点 result 去重键
  status TEXT NOT NULL,         -- ok | name-only | error
  body TEXT, body_chars INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL      -- canonical 内容最后更新时间（合并选新版本用）
);

-- 物理位置：一个来源里的一个文件
CREATE TABLE doc_locations (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,       -- 相对来源根的路径（不对外暴露绝对路径）
  name TEXT NOT NULL, folder TEXT NOT NULL, ext TEXT NOT NULL,
  mtime_ms REAL NOT NULL, size_bytes INTEGER NOT NULL,
  byte_hash TEXT NOT NULL,      -- 原始文件字节 sha256（用于不解析即可识别相同副本）
  text_hash TEXT,               -- 解析正文 sha256（ok 文档）/ NULL（未解析）
  merge_similarity REAL,        -- 通过近似重复自动合并挂入时的相似度（精确复用/普通位置为 NULL）
  UNIQUE(source_id, rel_path)
);
CREATE INDEX doc_locations_doc ON doc_locations(doc_id);
CREATE INDEX doc_locations_byte ON doc_locations(byte_hash);

CREATE TABLE chunks (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  start INTEGER NOT NULL, end INTEGER NOT NULL,  -- documents.body 的 UTF-16 偏移
  heading TEXT NOT NULL DEFAULT '',
  text_hash TEXT NOT NULL,
  embed_status TEXT NOT NULL DEFAULT 'pending', -- pending | ok | error | skipped
  embed_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX chunks_doc ON chunks(doc_id, ord);
CREATE INDEX chunks_pending ON chunks(embed_status);

CREATE TABLE chunk_vectors (
  chunk_id INTEGER PRIMARY KEY,   -- 仅保存当前模型；切换模型整表清空
  model_id TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vec BLOB NOT NULL,              -- Float32 little-endian，已 L2 归一化，dims*4 字节
  embedded_at REAL NOT NULL
);

-- 跨文档/跨模型复用的块向量缓存：相同块文本只嵌入一次
CREATE TABLE embedding_cache (
  model_id TEXT NOT NULL,
  chunk_text_hash TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vec BLOB NOT NULL,
  embedded_at REAL NOT NULL,
  PRIMARY KEY(model_id, chunk_text_hash)
);

CREATE VIRTUAL TABLE chunk_fts USING fts5(
  name, folder, heading, body, name_u, folder_u, heading_u, body_u,
  content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
);
```

- `documents.id` 是稳定逻辑 id：首次创建由内容哈希生成；改名/精确复制/近似自动合并/版本更新都保持 `docId` 不变；`doc_locations` 记录所有路径与版本别名，搜索/列表按逻辑文档只展示一条（representative location 取 canonical 最新版本），同时显示别名数/位置列表。
- 跨文件去重：同一文件被多处引用时只解析/切块/嵌入一次（`chunk_vectors` 属于 `documents`）；`embedding_cache` 再避免相同块文本在不同文档间重复调用嵌入模型。
- `chunk_fts.rowid = chunks.id`；列内容复用 `tokenize.ts` 双流分词；块文本按 `chunks.start..end` 从 `documents.body` 切片，不重复存正文。`chunk_fts.name/folder` 存该文档所有 location 的名称/目录去重合并结果，位置增减时仅更新这些列。
- `chunk_vectors.vec` 解析为 `Float32Array`（Buffer 按 dims*4 校验，损坏行跳过并记日志）。
- 版本（schema/chunker/tokenizer/embedding profile）变化按上节处理；整库重建只用于 schema/tokenizer 变化。
- 容量：20k 块 × 1024 维 × 4B ≈ 80MB DB；向量常驻内存再占 ~80MB（见 §9.4）。

### 7.1 切块规则

- 按段落优先、其次句子边界切块，目标 600–900 字符、上限 1000 字符、重叠约 120 字符（模型上下文短时可下调）。
- 偏移统一为 JS UTF-16 code unit（与现有 `String.slice`/24,000 分页一致）。
- `heading`：块前最近的短标题行（Markdown `#` 或 ≤30 字符独立行），识别不到留空。
- `text_hash = sha256(chunkText)` 用于嵌入缓存与变更检测。

## 8. 索引与嵌入管线

```
文件夹 watcher / 启动刷新
   → 忽略临时/锁/系统文件；scan diff（mtime+size）→ 新增/修改文件入队
   → 按 (source_id, rel_path) 找既有 location（改名在同一轮 scan 里用 byte_hash 识别）
   → 1. 计算原始字节 sha256 = byte_hash
      2. 若已有相同 byte_hash 的 location/doc：不解析，直接挂到已有 doc；
         同来源改名则更新该 location 的 rel_path（docId/chunks/vectors 不动）
      3. 否则 worker_threads 抽取 parseFileToText（64MB 上限、正文 1M 截断）
      4. 规范化正文（换行/BOM/首尾空白统一）→ text_hash / content_key
      5. 若已有相同 content_key 的 doc：复用其 chunks/vectors，仅新增 location，不重复嵌入
      6. 否则创建 documents + chunks + chunk_fts（FTS 立即生效，embed_status=pending）
   → 更新 doc_locations（mtime/size/hash），清理失去最后一个 location 的 doc 及其块/向量/FTS
   → 嵌入队列：按批（16–32 块）调用 EmbeddingProvider.embed(kind='doc')
   → 先查 embedding_cache(model_id, chunk_text_hash) → 命中直接复制向量
   → 未命中才调用 provider；校验 content_key/text_hash 未变化 → 归一化写 chunk_vectors + cache + embed_status=ok
   → 失败重试（最多 3 次，指数退避）→ embed_status=error（保留 FTS 可搜，UI 可见）
   → 新文档/内容变更文档的全部块嵌入完成后：近似重复检测（§8.1）
      命中阈值 → 合并进已有文档（保留目标 docId；新版本成为 canonical 时替换 body/chunks/vectors/FTS）、
                新位置挂到目标、删除临时新文档；未命中 → 保留为独立文档
```

- 嵌入队列串行、低优先级、可暂停/恢复；应用退出时保存 pending 状态，下次启动按 `embed_status='pending'` 继续。
- `documents` 删除/修改时事务删除旧 chunks/vectors/FTS 行；嵌入回写前复查 `content_key` 和 `text_hash`，避免旧结果写回新内容。
- 入队/扫描幂等：同一路径合并为单个队列项，DB 唯一约束（`UNIQUE(source_id, rel_path)`、`PRIMARY KEY(chunk_id)`、`UNIQUE(content_key)`）兜底，重复 watcher 事件不会生成重复记录。
- 嵌入缓存随模型切换清理（或按 `model_id` 分区保留，LRU 上限控制体积）。
- 进度：`{ docs, chunks, embedded, pending, failed, embeddingState: 'ready'|'loading'|'lexical-only' }` 暴露给 UI 与 IPC。
- 单块大小 / 批量大小 / 并发度作为常量（M0 基准后定值）；聊天等前台任务优先，嵌入解析用 worker，模型请求异步不阻塞主进程事件循环。
- 嵌入端点限流/超时：单请求超时（如 30s）、批量失败自动拆半重试；4xx 视为永久错误（记 error），5xx/网络错误重试。

### 8.1 近似重复自动合并（similarity threshold）

用户选定：**超过阈值的近似重复自动合并为同一文档**（不是仅提示），默认开启，阈值可在设置里调整；目录来源自动收录仍为默认行为。

**触发时机**：同一节点本地 KB 内，新文档或内容已变更文档的所有块嵌入完成后，在嵌入队列里串行执行（与索引同一队列，避免并发合并不一致）。纯 FTS 降级/嵌入不可用时不执行近似合并，只做精确内容去重；待嵌入恢复后新文档才参与比较。

**相似度定义**（全部在当前嵌入模型、L2 归一化向量上计算）：

- 块匹配：块 a 与块 b 的余弦相似度 `cos(a,b)`。
- 文档双向相似度：`docSim(A,B) = 0.5 * (mean_i max_j cos(a_i,b_j) + mean_j max_i cos(a_i,b_j))`（覆盖不同长度版本，新增/删减章节不会让整体失真）。
- 覆盖率：`cover(A,B)` = A 中与 B 某块余弦 `≥ chunkSimThreshold` 的块比例；`cover(B,A)` 同理。
- 词面护栏：`lexSim(A,B)` = 规范化正文的 token/shingle 集合 Jaccard（如 5-gram，含数字/英文/中文词元）。用于防止「同一套合同/发票/周报模板但金额、日期、对象不同」被误判为同一文档；跨语言版本自动合并默认不做（保留为独立文档）。

**合并条件**（全部满足）：

1. `docSim >= mergeDocSimThreshold`（M0 已按默认模型 fixture 标定：**0.90**）；
2. `cover(A,B) >= mergeCoverageThreshold` 且 `cover(B,A) >= mergeCoverageThreshold`（**0.80**）；
3. `chunkSimThreshold`（**0.90**）用于块匹配；
4. `lexSim >= mergeLexThreshold`（**0.45**；M0 实测正样本 0.576、模板负样本 ≤0.373，见 [kb-m0-embedding-benchmark.md](./kb-m0-embedding-benchmark.md)）。

阈值存于配置（可按模型分别保存），改动只影响之后新索引/变更的文档；不自动回溯重扫旧文档（可提供手动“重新检查相似文档”按钮，后续）。

**合并动作**：

- 在通过条件的已有文档中选 `docSim` 最高者为目标（同分取 `updated_at` 较新者）；目标 `documents.id` 保持不变。
- 保留所有 `doc_locations`：新文件位置挂到目标 `doc_id`，写入 `merge_similarity`；已有位置保留。
- **canonical 内容选新版本**：比较新文件与目标当前 representative location 的 `mtime_ms`（相等时以新索引内容为准）。若新内容更新：用新内容的 `body / content_key / content_hash / chunks / chunk_vectors / chunk_fts` 替换目标（嵌入优先复用 `embedding_cache`，只补新块）；旧版本不再单独建立索引/向量，仅保留其文件位置作为别名。若目标内容更新：丢弃新文档的块/向量，只把新位置附加到目标。
- 精确内容相同（`content_key` 相等）仍走 §8 的精确复用路径（不进入相似度计算）。
- 目标正文更新是单事务：更新 `documents`、删旧/写新 chunks+vectors+FTS、改 `doc_locations`、删临时新文档；嵌入回写前复查 `content_key`。
- **移除位置**：删除/移除来源时只删对应 location；文档在最后一个 location 消失时才删除。若被移除的正是 canonical 新版本位置，则从剩余 location 中取 `mtime_ms` 最新者重新解析重建 canonical 内容（源文件不可读则标 error，不回退丢失内容）。
- **可逆性**：v1 合并后的旧版本不再独立可检索；设置里可关闭自动合并或调高阈值后重新添加/重新索引需要独立的文件。后续可加“拆分为独立文档”操作（非 v1）。
- **跨节点边界**：自动合并在各节点本地 KB 索引阶段进行；跨节点搜索仍只按 `content_hash` 去重（同一内容）。不同节点上版本略不同的近似文档在 v1 不跨节点合并，展示为各自结果（后续可让 search 响应带文档级指纹再做跨节点归并）。
- 设置项：**自动合并相似文档**（默认开）、相似度阈值（高级，默认 M0 标定值）、块覆盖率/词面阈值仅配置文件/高级设置暴露；纯 FTS 降级时自动跳过。

## 9. 检索流程

### 9.1 本地检索（向量主 + FTS 混合）

1. 计算查询向量：`embed(query, 'query')`（带模型要求的前缀）；失败/未就绪 → 仅 FTS 降级。
2. 向量召回：对本地 `chunk_vectors` 中与当前模型匹配的块做暴力余弦（归一化点积）取 top-K（K=24–40，可配）；按块 `documents.status='ok'` 过滤。
3. 词法召回：复用现 FTS 表达式 + 块级 `chunk_fts`，取 top-K；权重 `name 8 / heading 4 / folder 2 / body 1`。
4. 融合：向量结果与 FTS 结果按 RRF 合并（`Σ 1/(60+rank)`）；文档内折叠保留每文档 1–2 个最佳块；计算本地最佳向量相似度 `bestSim`。
5. 返回：`docId, name, folder, ext, contentHash, snippet, start, score, source`；`snippet` 可用向量命中块文本生成（不需要 FTS 命中）。
- 检索模式配置：`hybrid`（默认）| `vector`（纯向量，用户明确要求时）| `lexical`（降级/排错）。

### 9.2 本地优先与扇出阈值

- `auto`（默认）：本地 `bestSim >= minScore` 且向量可用 → 直接返回本地，不出局域网；否则扇出到在线 peer。
- `minScore` 是余弦相似度阈值，需按选中模型在评测集上标定；默认模型 `qwen3-embedding-0.6b-q8` 的 M0 标定值为 **0.28**（正样本最低 0.376、无关问题最高 0.162，详见 [kb-m0-embedding-benchmark.md](./kb-m0-embedding-benchmark.md)），不同模型不可通用；FTS 命中不能替代阈值判断，只能在无向量能力时作为降级（此时以本地命中数为准）。
- 显式参数覆盖：`scope:'local'` 禁用扇出；`scope:'lan'` 强制扇出（本地有结果但模型认为不够时可再搜）。

### 9.3 局域网扇出与聚合

```
search_knowledge_base(query, limit=8, scope='auto')
  1. 本地检索（§9.1）→ bestSim / 本地结果
  2. 未达阈值或 scope='lan'：
      a. peer 表为空/过期 → 发 probe 等最多 400ms
      b. 对在线 peer 并行 POST /kb/v1/search：
         { q, limit, queryVector: base64(float32), modelId, dims }
         - 单 peer 超时 1200ms，总预算 1500ms；失败短期冷却
         - peer 若模型画像相同且提供向量 → 对方做向量+FTS 混合检索；
           否则只做 FTS，并在结果标注 degrade:'lexical'
  3. 合并：跨来源 RRF（各来源按自己的排名序列）；向量相似度只在同模型来源间可比较，
     作为 tie-break/排序参考，不混算不同模型的绝对值；按 content_hash 去重（跨节点同内容只保留一条，
     合并位置/来源展示）；
     同分时本地 > 局域网；最终截断 limit≤20；无可用 peer 时返回本地并附“无可用节点”说明
```

- 应答节点**不重新嵌入查询**：提问方只嵌入一次，把 query vector 随请求发给 peer；没有嵌入运行时的节点也能提供向量检索（只要它索引时已用相同模型建好向量）。
- 若请求方暂无嵌入（降级），可只发 `{q}`，peer 也只做 FTS。
- 不做级联转发/多跳；每个 peer 只查自己的本地库。

### 9.4 向量搜索性能与升级路径

- v1 暴力余弦：内存中按 `dim` 连续存归一化向量（Float32Array 矩阵），查询=批量点积 + 部分 top-K；10k 块 × 1024 维约 1–3ms 级 JS 运算，20k 块仍可控（以实测为准）。
- 设计上限：**单节点 20,000 块（约 10–15MB 纯文本 / 80MB 向量）**；超过后在 worker 中执行或升级 ANN。
- 达到上限的信号：查询搜索 >100ms 或内存占用不可接受 → 升级路径依次：移入 worker → sqlite-vec/向量扩展 → HNSW/sqlite-vec 独立索引；接口（`vectorSearch(modelId, qvec, topK)`）保持不变。
- 注释中按规范标 `ponytail:` 记录该已知上限与升级路径。

## 10. 局域网对等协议

### 10.1 发现：复用现有 UDP 45991

扩展现有 `local-models/lan-share.ts` 公告（把模块职责泛化为通用 LAN presence，UDP 端口不变）：

```jsonc
{
  "app": "easyoffice", "proto": 1, "kind": "announce",
  "instanceId": "eo-<uuid>", "name": "<hostname>",
  "kb": {
    "port": 8473,
    "docs": 128, "chunks": 940, "embedded": 940, "v": 1,
    "embed": { "modelId": "<实际模型>", "dims": 1024, "revision": "<hash>" },
    "keyId": "<密钥哈希前8字节>",
    "ts": 1766330000,
    "mac": "<HMAC-SHA256>"
  }
}
```

- 复用 `broadcastTargets()`、2s 心跳、12s TTL、goodbye、`readLanInstanceId()`；新增 `kind:'probe'` 即时探测，同密钥 peer 立即回 `announce`（<400ms）。
- IP 取 UDP 源地址；按 instanceId 去重并忽略自己；`mac`/`keyId` 不匹配直接丢弃。
- 手工 `host:port` 种子地址兜底（跨 VLAN/广播被拦），同样需要团队密钥；ne mDNS。
- 公告只携带模型画像/数量，不携带文档内容、查询词或密钥。

### 10.2 鉴权与配置

- 团队密钥（用户输入口令）：`authToken = HMAC-SHA256(key, "eo-kb-auth")`（Bearer），`announceKey = HMAC-SHA256(key, "eo-kb-announce")`（公告 mac）；不广播密钥。
- 配置 `userData/kb-share.json`（0600）：`{ share, discover, sources, port, key, peerName, seeds, embedding: { provider, modelId?, baseUrl?, apiKey?, model?, dims?, profileLabel? } }`（来源与嵌入配置也可分文件；结构见 §12）。
- 模型兼容：公告/API 校验 `embed.modelId+dims+revision`；不匹配的节点仍可做 FTS 检索但结果标 `degrade:'lexical'`，UI 节点列表显示模型不兼容提示。

### 10.3 HTTP API（`/kb/v1`，默认 8473）

| 方法/路径 | 请求 | 响应 |
|---|---|---|
| `GET /kb/v1/info` | — | `{ v, peerId, name, docs, chunks, embedded, pageChars, maxBodyChars, embed: { modelId, dims, revision } | null }` |
| `GET /kb/v1/files?offset=&limit=` | — | `{ docs: [{ docId, name, folder, ext, sizeBytes, mtimeMs, contentHash, status, truncated? }] }` |
| `POST /kb/v1/search` | `{ q, limit?, queryVector?: base64(float32), modelId?, dims? }` | `{ hits: [{ docId, name, folder, ext, contentHash, snippet, start, score?, mode: 'vector'|'lexical' }], mode: 'hybrid'|'vector'|'lexical' }` |
| `GET /kb/v1/files/:docId/text?offset=&maxChars=` | — | `{ text, totalChars, offset, truncated }`（maxChars≤24000） |
| `GET /kb/v1/files/:docId/content` | — | 原始文件字节流（仅打开引用时按需） |

- 请求体上限 64KB（容纳 4096 维 float32 base64）；q≤200 字符；limit≤20；`queryVector` 必须与 `dims` 匹配且为有限数值，否则 400。
- 服务端只接受 `docId`，查表后校验 `rel_path` 仍在对应来源根内（防 `..`/符号链接越界）；不暴露本机绝对路径/用户名/来源配置。
- `/content` 单文件 ≤64MB（与抽取上限一致），走流式；未知 docId → 404；错误统一 `{error:{code,message}}`。
- 只读，不接受写入；`create_document` 仍写本机目录。

### 10.4 生命周期

- `kb-host` 仅 `share=true` 时监听 `0.0.0.0:8473`；`discover=true` 才监听 UDP/显示查询；关闭即停监听并发 goodbye、清对端表。
- 端口占用/绑定失败只记录 UI 状态，不崩溃；`before-quit` 关闭 HTTP/UDP/SQLite 与嵌入队列。
- Windows 首次监听触发防火墙授权，UI 提示放行专用网络；应用须运行中才可被查询（与现有本地模型 LAN 共享一致）。

## 11. 读取、引用与 skill 契约

- 本地文档：`path` = 本机绝对路径；`cite = filenav:///abs/path`。
- 远程文档：规范 `path` = `userData/kb-cache/<peerId>/<docId>/<name>`，`cite` 沿用 `filenav://` 指向该缓存路径，并带 `remote = { peerId, docId, contentHash }`。
- 读工具：`read_knowledge_file({ path, offset })`（废除按语料下标 `index` 的读取方式，避免列表变动错位）；本地绝对路径 → 本地读取；`kb-cache` 路径 → 聚合器向 peer `/files/:docId/text` 分页拉取（超时/离线返回明确错误）。
- `search_knowledge_base({ query, limit?, scope? })` 返回每条命中含 `folder/name、path、cite、source、snippet、read`；模型引用只允许复制工具返回的 `cite`。
- 引用校验：`knowledge-base-skill` 维护本回合白名单 = 搜索结果返回过的 `cite` 路径 + `alsoCitable()`（本会话新生成文件/附件）；`verifyResponse` 拒绝白名单外引用。
- 上下文注入：知识库不再预注入完整文件清单（嵌入检索不需要“知道文件名”）。每轮只给 `KB_GUIDE` + 来源摘要（来源数/文档数/已嵌入状态，必要时提示降级），大幅省 token。面板 UI 的文档计数/`@` 提及仍可通过 `kbList`（分页/搜索）获取本地 KB 文档。
- 打开引用：主进程 `ensureRemoteFile(path)` 检查 `kb-cache` 路径，缺失或 `contentHash` 不符则从 peer `/content` 流式拉取后再交给现有打开逻辑；各编辑器渲染层不改。缓存上限 512MB LRU；peer 离线时已缓存文件仍可打开。
- 工具名 `search_knowledge_base` / `read_knowledge_file` 保持不变，更新 `KB_GUIDE`（语义检索说明、`scope` 使用、读返回的 `path`、引用规则、无结果时改写问题重试）。

## 12. 设置、IPC 与界面

### 12.1 配置与 IPC

- 配置 `userData/kb-share.json`：来源列表、共享/发现开关、端口、团队密钥、种子地址、嵌入 provider 配置（本地模型 id 或 endpoint url/key/model + dims）。密钥与 endpoint key 以 0600 保存，界面掩码显示。
- IPC（`shared/home-api.ts` 类型 + preload）：
  - `kbGetSettings()` / `kbSetSettings(patch)`：读写来源/嵌入/共享配置并即时生效（启停 host、重配 watcher、重排嵌入队列）。
  - `kbGetStatus()`：`{ sources, docs, chunks, embedded, pending, failed, embedding: { state, profile?, error? }, peers: [{ peerId, name, ip, port, docs, embed, compatible, lastSeen }], own: { sharing, port, error? } }`。
  - 既有 `kbList/kbSearch/kbRead` 保留名字，内部换成新聚合器；`kbList` 返回本地 KB 文档（分页），不再读星标。
  - 新增 `kbIndexNow()`（手动重建/刷新）、`kbTestEmbedding()`（连接/嵌入自检）、`kbImportStarred()`（一次性迁移，可选）。

### 12.2 设置界面（新增“知识库”分区）

- **来源**：添加目录/文件、排除目录、移除来源、文档列表与状态（已索引/仅名称/错误/嵌入中/失败+原因）、手动重新索引。
- **来源**重复提示：添加已被目录来源覆盖的文件/目录时直接拒绝并说明覆盖关系；逻辑文档列表显示内容去重后的文档与别名位置（多个路径同内容只一行）；支持“保存文档时自动加入知识库”开关（默认关）。
- **内容去重/相似合并**：目录来源默认自动收录（无额外开关）；“自动合并相似文档”开关（默认开）+ 相似度阈值（高级，M0 标定默认值）；文档列表显示合并后的别名位置数与相似度，移除位置只影响该位置。
- **嵌入模型**：选择本地嵌入模型（若采用内置角色）或填 OpenAI 兼容端点；显示维度/状态/上次错误、测试按钮；云端端点需勾选“允许文本发送到该端点”。
- **局域网共享**：`share` / `discover` 开关、团队密钥（掩码/显示/轮换）、端口、在线节点（名称/IP、文档数、模型画像兼容标记）、手工种子地址、防火墙提示。
- **迁移/清理**：可选“导入现有星标为来源”；移除来源时提示会删除本地索引与缓存（不删源文件）。
- 文案：`KbAskPanel`、help topics 中“星标文件构成知识库”的说明全部改写为知识库来源/语义检索；新增 i18n key 需同步 `zh.ts` 与所有语言分片；颜色只用语义 token。
- Home 的星标功能保留为普通收藏（不参与知识库）；如果后续确认要彻底移除星标入口，再单独立项，不在本次知识库重构里做删除。

## 13. 安全与隐私边界

| 项 | 规则 |
|---|---|
| 数据范围 | 仅显式来源目录/文件进入 `kb-index.db` 并可被局域网检索；不读星标/最近；不复用 `file-index.db` |
| 嵌入计算位置 | 默认本机/局域网内自建端点；使用云端 `/v1/embeddings` 必须显式确认（文档文本会离开本机） |
| 局域网鉴权 | 团队密钥派生 Bearer + 公告 HMAC；错密钥不响应、401；简单限流/请求体上限 |
| 路径安全 | API 只接受 docId；DB 查路径后规范化必须仍在来源根内；`/content` 流式且限大小 |
| 查询隐私 | 公告不含查询词/内容；查询文本与查询向量只经 HTTP 单播发给密钥匹配节点；无多跳转发 |
| 已知风险（v1 接受） | HTTP 明文与 UDP 公告可被局域网嗅探；团队密钥只做访问控制。后续复用 `lan-workspace-plan.md` 的 TLS + ed25519 设备配对升级传输层，接口不变；用 `ponytail:` 注释记录 |

## 14. 失败与降级矩阵

| 场景 | 行为 |
|---|---|
| 嵌入模型未安装/未启动/端点不可达 | `lexical-only`：FTS 仍可搜；UI/工具结果标注降级；后台继续重试/提示配置 |
| 部分块嵌入失败 | 失败块 `embed_status=error` 保留 FTS；其余向量可用；UI 显示失败数并可重试 |
| 索引时嵌入未完成 | 文档与 FTS 已可搜，未嵌入块不被向量召回；进度可见 |
| 模型切换/维度变化 | 清空向量→全部 `pending` 后台重嵌入；期间纯 FTS 工作；跨节点旧向量不兼容时标 `degrade:'lexical'` |
| 本地 `bestSim < minScore` | `auto` 扇出到在线 peer；无 peer/超时返回本地并附说明 |
| 某 peer 超时/离线 | 跳过并短冷却，其余结果照常；读取时来源离线则返回明确错误（已缓存文件可打开） |
| 对端模型画像不一致 | 只做 FTS（或忽略向量），结果标 `degrade:'lexical'`；节点列表提示不兼容 |
| 团队密钥不一致 | 公告丢弃、HTTP 401；UI 提示密钥不匹配 |
| 端口被占用 / 无网络接口 | 记录 UI 状态，本机检索照常；不崩溃 |
| 大文件/不支持格式 | 超 64MB 或解析失败记 name-only/error，不进入向量检索 |
| 同一内容多路径/多来源 | 合并为一个逻辑文档 + 多条 location；搜索只返回一条；删掉一个位置/来源仍保留文档直到最后一个位置消失 |
| 文件仅 mtime 变化内容未变 | 只更新 location 元数据，不重新切块/嵌入 |
| 文件在来源内改名 | 同轮 scan 按 byte_hash 识别，更新 location.rel_path，docId/块/向量不变 |
| 添加被已有来源覆盖的目录/文件 | 规范化与覆盖检查拒绝重复添加并提示 |
| 近似重复（超过阈值） | 自动合并为同一文档：新版本成为 canonical 内容，位置都保留；设置可关闭/调阈值 |
| 近似重复但未达阈值 / 同模板不同内容 | 保持独立文档（词面护栏阻止模板误合并）；不自动合并、不丢弃 |
| 嵌入不可用时 | 只做精确内容去重，不做近似合并；恢复后新文档再参与比较 |

## 15. 性能与限额

- 抽取：单文件 64MB、正文上限 1,000,000 字符；块 600–900 字符、重叠 120。
- 嵌入批：16–32 块/请求；单请求超时 30s；失败拆半重试最多 3 次；队列串行防占满 CPU/端点。
- 查询：embed 超时 ~5s（本地小模型正常 <300ms）；搜索单 peer 1.2s，扇出总预算 1.5s；`minScore` 按模型标定。
- 向量规模上限 v1：单节点 ≤20,000 块（§9.4）；内存/延迟超阈值时按升级路径处理。
- HTTP 限额：请求体 ≤64KB、q≤200 字符、limit≤20、maxChars≤24,000、`/content`≤64MB；并发搜索连接上限（如 8）+ 简单限流。
- 远程文件缓存 ≤512MB LRU（可配）；已缓存文件可离线打开。

## 16. 测试与验收

### 单元/集成（纯 Node/vitest）

- `chunk`：中英混排、段落优先、重叠、UTF-16 偏移与 `body.slice` 一致。
- 嵌入 provider：用**确定性假 provider**（按文本生成可控向量，如哈希/手工映射）跑通全部单测；真实模型的冒烟测试单独标记，不阻塞 CI（M0 另做基准脚本）。
- `kb-store`：来源增删改、chunks/vectors/FTS 事务、`text_hash/content_hash` 防旧回写、模型切换清向量、损坏向量跳过、schema 版本重建。
- `去重/自动收录`：同字节不同路径→同一 doc + 两条 location 且只嵌入一次；不同字节但解析正文相同→同一 doc；仅 mtime 变化→不重新嵌入；改名→docId 稳定；编辑内容→新 doc、旧无 location 时删除；嵌套/覆盖来源被拒绝；临时/锁文件被忽略；`embedding_cache` 命中不调 provider；跨 peer 同 content_hash 结果合并一条。
- `近似重复自动合并`：模拟阈值以上正样本（含新增章节/版本更新）合并为同一 doc 且 canonical 取最新版本、位置全部保留、只补嵌新块；负样本（同模板不同金额/日期/对象、主题相近不同文档）不合并；阈值边界；关闭开关后不合并；嵌入不可用（lexical-only）时不合并；移除 canonical 位置后剩余位置重建；移除最后位置后清理。
- `向量检索/融合`：归一化点积、top-K、RRF 融合、同文档折叠、`hybrid/vector/lexical` 模式、阈值判定。
- `聚合器`：本地达阈值不扇出（假 peer 计数为 0）、低于阈值扇出、`scope` 覆盖、并发超时部分失败、模型画像不匹配降级、contentHash 去重、本地优先 tie-break。
- `kb-auth`/`kb-discovery`：token/HMAC 派生、错密钥/过期/自己忽略、probe 回复、`kb.embed` 画像解析校验。
- `knowledge-base-skill`：`read({path})`、引用白名单（搜索返回 cite 才允许）、上下文不含完整文件清单。
- `ensureRemoteFile`：远程缓存拉取、哈希校验、离线错误。

### 验收场景（局域网双节点或注入 peer 表）

1. 添加来源 → 抽取与嵌入进度可见 → 语义查询（与原文不同措辞/跨语言）能召回对应块并带 start；读取返回正文；引用可点击打开。
2. 本地相似度足够时不查询 peer（请求计数断言）；`scope:'lan'` 强制查询；本地不足时扇出并合并来源标签。
3. 同模型 peer 用 query vector 做向量检索（peer 查询时无嵌入调用）；不同模型 peer 自动降级 FTS 并标注。
4. 嵌入端点停机 → 自动降级 lexical-only，恢复后 pending 块继续嵌入；模型切换触发重嵌入且期间 FTS 可用。
5. 节点退出/端口占用/错密钥/越权 docId/路径穿越全部覆盖；旧星标不再影响知识库结果。
6. 检索评测集（20–50 条：同义改写、中英混合、精确编号、长文档）记录 hit@3/MRR、阈值分布、embed 延迟、本地/扇出延迟；对比整文件 FTS 基线。

## 17. 分期与交付

| 阶段 | 内容 | 验收 |
|---|---|---|
| **M0 嵌入后端验证** | 验证随包 llama.cpp 的 `--embedding`/`--pooling`/`/v1/embeddings`；落一条核验过 sha256 的多语言 GGUF 嵌入模型目录项；基准 CPU/GPU 延迟、维度、前缀要求；标定 `minScore`；决定默认后端（必要时转 ONNX/外部端点） | 基准报告与 `EmbeddingProfile` 默认值；本地嵌入调用成功 |
| **M1 来源 + 块级存储 + 嵌入管线** | 知识库来源替代星标来源模型（目录来源默认自动收录、规范化/覆盖检查/忽略临时文件）；`kb-store`（documents + doc_locations + chunks/vectors/embedding_cache/fts，精确去重 + 近似重复自动合并）；chunk 器；`kb-indexer` 抽取与嵌入队列/重试/进度/模型切换；嵌入 provider（本地/兼容端点）；FTS 降级 | 单元测试+假 provider 全绿；来源目录索引/嵌入完成且重复文件/改名/仅元数据变化不产生重复或重嵌；近似重复按阈值合并、负样本不合并；移除来源清干净 |
| **M2 本地检索 + skill/UI 迁移** | 本地向量+FTS 混合检索/RRF/阈值/缓存；`knowledge-base-skill` 新契约（path 读取、引用白名单、上下文摘要）；`kbList/kbSearch/kbRead` 改接新库；Home KbAskPanel/Docs AiPanel 文案与状态；设置页来源/嵌入/索引进度/迁移星标按钮 | 语义查询召回测试通过；旧星标不参与；设置页可管理来源并看进度；i18n/主题检查通过 |
| **M3 节点服务 + 发现 + 聚合** | `kb-auth`、`kb-host`（含 queryVector 搜索）、`kb-client`、复用 UDP 45991（公告 `kb` 块/probe/模型画像）、聚合器本地优先扇出/RRF/降级、远程读取缓存与 `ensureRemoteFile`、引用校验 | 双节点验收场景 1–5 通过；错误密钥/越权/超时回退通过 |
| **M4 打磨** | 节点列表/模型兼容提示/密钥轮换/种子地址/防火墙提示/日志；检索评测脚本；性能与内存检查 | 验收场景 6 达标；两个节点完整走通共享问答 |

后续按需（不改协议契约）：sqlite-vec/HNSW（超过 20k 块）、主机端 rerank/查询扩展、客户端上传贡献、TLS/设备配对、mDNS、与工作区服务合并端口、headless 常驻。

## 18. 已定默认项（评审确认或修改）

| 项 | 默认决定 | 备选/何时改 |
|---|---|---|
| 语料 | 废除星标；知识库来源 = 显式添加的目录/文件（可排除、可移除）；`share` 开启时整个本地 KB 对同密钥节点可见 | 需要按来源分别控制共享时加 per-source share |
| 检索 | 向量主 + FTS 混合（RRF），默认 `hybrid`；可配 `vector`/`lexical` | 只想纯向量可默认设 `vector`（丢弃 FTS 召回） |
| 嵌入后端 | 默认内置本地 GGUF 嵌入模型（复用 `local-models` + llama.cpp；M0 已验证 b13171 支持嵌入，默认条目 `qwen3-embedding-0.6b-q8` 已落 `EMBEDDING_CATALOG`）；兼容 OpenAI `/v1/embeddings` 端点；云端需显式确认 | llama.cpp 不支持嵌入时转 ONNX worker 或要求配置外部端点（M0 已验证无需） |
| 标定阈值（默认模型） | `minScore=0.28`；合并阈值 `docSim=0.90 / coverage=0.80 / chunkSim=0.90 / lexSim=0.45`（M0 fixture 实测，按模型画像保存；M1 扩充评测集后微调） | 换嵌入模型必须重新标定 |
| 向量搜索 | v1 内存暴力余弦，单节点 ≤20k 块，超限入 worker/ANN | 语料更大或延迟 >100ms 时上 sqlite-vec/HNSW |
| 模型兼容 | 团队推荐同一嵌入模型；不同模型 peer 只做 FTS 并标 `degrade:'lexical'` | 要求严格同模型可拒绝跨模型查询 |
| 扇出条件 | `auto`：本地 `bestSim < minScore`（按模型评测标定）或本地无向量命中时扇出；`scope:'lan'/'local'` 覆盖 | 有 rerank 后改融合分数阈值 |
| 查询向量 | 提问方计算一次并随 HTTP 发给 peer（peer 无需查询时嵌入）；不级联 | 若担心向量外发（不可逆但泄露信息有限）可改为 peer 本地嵌入 query |
| 发现/鉴权 | 复用 UDP 45991 公告（加 `kb.embed`）+ probe；团队密钥 Bearer/HMAC；HTTP 8473；手工种子兜底；v1 明文 | 不可信局域网再接 TLS/设备证书 |
| 写入 | 共享库 v1 只读；文件在来源本地修改、自动重索引 | 协作贡献时加 `POST /files` |
| 旧星标 | Home 收藏功能保留但不进知识库；设置页提供一次性“导入星标为来源”（默认不做） | 要彻底删星标入口另立需求 |
| 自动收录 | 目录来源 watcher 自动增量收录；忽略临时/锁/系统文件；可选“保存文档时自动收录”（默认关） | 需要更多来源钩子（如指定应用保存目录）时再加 | 
| 去重策略 | 内容身份去重（`documents` + `doc_locations`）：相同解析正文（或不可解析时的相同字节）只保留一个逻辑文档；来源配置规范化防嵌套；块级 `embedding_cache`；跨 peer 按 `content_hash` 合并结果 | — |
| 近似重复合并 | 默认开启；超过标定阈值（`docSim` + 双向覆盖率 + 词面 Jaccard + 块相似度）自动合并为同一文档，保留目标 docId、canonical 取最新版本、所有位置保留；阈值可在设置调整；嵌入不可用时跳过；跨节点只做同 content_hash 去重 | 负样本评测标定阈值；需要时加手动“重新检查/拆分” |

## 19. 实现状态（2026-12-22）

已落地 M0–M4：
- **M0**：b13171 嵌入支持验证、`qwen3-embedding-0.6b-q8` 目录条目（sha256 已核验）、基准脚本与阈值标定（见 [kb-m0-embedding-benchmark.md](./kb-m0-embedding-benchmark.md)）。
- **M1**：块级存储（documents/doc_locations/chunks/chunk_vectors/embedding_cache/chunk_fts）、来源规范化、自动收录、精确去重、近似重复自动合并与 canonical 修复。
- **M2**：本地向量+FTS 混合检索/RRF 降级、skill 新契约（摘要上下文/scope/按路径读取/引用白名单）、`kb:*` IPC 迁移、Home/Docs 面板接入、主界面「知识库」管理页（来源/文档/嵌入模型/合并阈值/导出导入/维度说明）。
- **M3**：复用 UDP 45991 的签名公告（kb 块/模型画像/probe/goodbye）、团队密钥 Bearer/HMAC、内嵌 `kb-host`（`/kb/v1` 只读 API）、`kb-client`、本地优先阈值扇出聚合、远程文档 `kb-cache` 按需拉取与引用打开。
- **M4**：管理页局域网设置（共享/发现/端口/密钥生成/种子/在线节点与兼容标记/本机地址/防火墙提示）、导出导入纯函数与回环测试、文本抽取迁入 worker_threads、缓存路径安全清洗。

当前已知边界（后续按需）：
- 局域网仅只读；不支持客户端上传贡献、级联转发、TLS/设备证书（团队密钥 Bearer/HMAC + HTTP 明文是本阶段取舍）。
- 向量检索仍为内存暴力余弦（≤20k 块目标），超限需迁 worker/ANN/sqlite-vec。
- 单文件来源靠启动/搜索时 stale refresh 与手动同步索引，目录来源才挂 FolderWatcher。
- 远端节点不兼容模型画像时只做关键词检索；跨节点仅按 content_hash 去重，不做近似重复跨节点合并。
