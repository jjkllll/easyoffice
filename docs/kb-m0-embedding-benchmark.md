# M0 嵌入后端验证与阈值标定（知识库）

> 状态：M0 已完成。对应架构：[lan-knowledge-base-architecture.md](./lan-knowledge-base-architecture.md)。
> 脚本：`tools/kb-embedding-bench.mjs`（可复跑，`--model <gguf>`；也可 `--url <OpenAI 兼容端点>`）。

## 1. 结论

- **随包 llama.cpp 支持嵌入**：b13171 `llama-server` 的 `--help` 含 `--embedding`、`--pooling {none,mean,cls,last,rank}`、`--embd-normalize N`；实际以 `--embedding --pooling last --embd-normalize 2` 启动后 `/v1/embeddings` 正常返回 1024 维向量，范数 1.0000。
- **默认嵌入模型已核验并可下载**：`qwen3-embedding-0.6b-q8`（Qwen/Qwen3-Embedding-0.6B-GGUF，Q8_0，639,150,592 字节 ≈ 0.595 GiB，Apache-2.0，上下文 32k，1024 维，last pooling，支持 query 指令）。ModelScope 文件列表给出的 LFS SHA-256、HEAD 响应头与本机下载后 `Get-FileHash` 三者一致：`06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439`。
- **结论**：默认后端采用「复用 local-models 本地 llama.cpp + 嵌入 GGUF」路线，不需要 ONNX 备选或 Ollama；OpenAI 兼容嵌入端点保留为兼容后端。

## 2. 验证环境

| 项 | 值 |
|---|---|
| 平台 | Windows x64 |
| llama.cpp | 项目随包 b13171（`apps/shell/build/llama/win32-x64/llama-server.exe`） |
| CPU | Intel Core i5-7200U，2 核 / 4 线程 |
| GPU | Intel HD Graphics 620（Vulkan 试跑反而更慢，见 §5） |
| 启动参数 | `--embedding --pooling last --embd-normalize 2 -c 4096 -t 4 -ngl 0 --no-warmup` |
| 模型 | `Qwen3-Embedding-0.6B-Q8_0.gguf`，从 ModelScope 下载到 `userData/models/llm/qwen3-embedding-0.6b-q8_0/` |

## 3. 端点与模型冒烟

- 就绪耗时（模型加载到 `/v1/models` 200）：约 **1.6 s**。
- 探测输入「知识库检索测试」「hello world」：返回 2 条，**dims=1024**，向量有限且 **L2 norm=1.0000**。
- 目录条目字段已落入 `packages/local-models/src/embedding.ts`（含 sources、digest、dims/pooling/queryPrefix）；`runtime.ts` 增加 `embedding` 槽位、`--embedding/--pooling/--embd-normalize 2` 启动参数、`embedTexts()` 与 `probeEmbedding()`。

## 4. 基准与阈值标定

fixture：13 份中英混合文档（合同、手册、技术文档、会议纪要、制度、发票模板等），11 条查询（含同义改写、跨语言、无关问题），3 组近似重复对照。查询侧使用目录中的指令前缀 `Instruct: Given a query, retrieve relevant passages that answer the query\nQuery: `，文档侧不加前缀。

### 4.1 检索相似度（chunk 级最大余弦）

| 指标 | 实测 |
|---|---|
| top-1 命中 | 9 / 10（唯一未中：远程办公 V2 查询命中 V1，V1/V2 本就是近似重复） |
| top-3 命中 | 10 / 10 |
| 正样本最低余弦 | 0.3762 |
| 正样本平均余弦 | 0.5972 |
| 无关问题最高余弦 | 0.1616 |
| 建议 `minScore`（本地足够、不扇出） | **0.28**（区间 0.1616–0.3762 之间，偏保守召回） |

### 4.2 近似重复自动合并阈值

| 对照 | docSim | 双向覆盖率(≥0.90) | 词面 shingle Jaccard |
|---|---|---|---|
| remote-v1 vs remote-v2（正样本：修订版） | 0.9502 | 1.00 / 1.00 | 0.5761 |
| lease vs lease-template（负样本：同模板不同主体/金额/日期） | 0.7825 | 0 / 0 | 0.3727 |
| invoice-a vs invoice-b（负样本：同发票模板不同货物/金额/日期） | 0.7421 | 0 / 0 | 0.1929 |

按此 fixture 标定的默认阈值（只对该模型画像生效；换模型须重新标定）：

- `minScore = 0.28`
- `mergeDocSimThreshold = 0.90`
- `mergeCoverageThreshold = 0.80`
- `chunkSimThreshold = 0.90`
- `mergeLexThreshold = 0.45`

> 说明：初稿里的词面阈值 0.75 会把正样本（0.5761）挡掉，已按实测改为 0.45；负样本同时被词面护栏和覆盖率拦住，不会误合并。fixture 较小，M1 再扩充评测集（含更多模板负样本）微调并保持阈值可配置。

## 5. 性能观测（CPU 笔记本）

| 操作 | 实测 |
|---|---|
| 13 个约 100–200 字的 chunk 嵌入（单请求批量提交） | 13.8 s（约 1.06 s/块） |
| 11 条短查询嵌入（单请求批量提交） | 6.0 s（约 0.55 s/条） |
| 8 × 315 字文本：`-t 4 -ngl 0` | 11.1 s |
| 同上 `-t 8 -ngl 0` | 10.7 s（只有 4 逻辑核心，提升有限） |
| 同上 `-t 8 -ngl 99`（Intel 核显 Vulkan） | 13.0 s（更慢） |

结论与 M1 约定：

- 该机型上嵌入是 CPU 密集型，约 1 s/块；大量文档初次索引应作为后台低优先级队列并显示进度，不阻塞聊天。
- 批量输入只省 HTTP 往返，llama-server 在同一请求里仍逐条计算；每批 16–32 块的控制粒度即可。
- 无独显/核显较弱的机器嵌入默认 `gpuLayers: 0` 更稳；有 NVIDIA/Apple GPU 的机器再走硬件探测决定；后续可让知识库指向局域网内共享的嵌入端点以集中算力（协议已支持 OpenAI 兼容端点）。
- 0.6B Q8_0 权重约 609 MB，安装检查按 `weightGB: 0.6` 预留磁盘（1.2×+1GB 余量规则）。

## 6. 本轮代码改动

- `packages/local-models/src/types.ts`：`role` 增加 `embedding`，`api` 增加 `embeddings`，新增 `EmbeddingModelMeta`（dims/pooling/queryPrefix/docPrefix）。
- `packages/local-models/src/embedding.ts`：新增 `EMBEDDING_CATALOG`（Qwen3-Embedding-0.6B-Q8_0，含核验过的 sha256）。
- `packages/local-models/src/index.ts`：导出 `EMBEDDING_CATALOG`、`EmbeddingModelMeta`。
- `apps/shell/src/main/local-models/runtime.ts`：新增 `embedding` 槽位/端口（18328、18329）、嵌入启动参数、`embedTexts()`、`probeEmbedding()`。
- `apps/shell/src/main/local-models/cloud-catalog.ts`：`activeEmbeddingCatalog()`（当前内置目录，云端目录暂无嵌入列表）。
- `tools/kb-embedding-bench.mjs`：可复跑的嵌入基准与阈值标定脚本。
- 测试：`packages/local-models/tests/embedding.test.ts`、`apps/shell/tests/local-models-runtime.test.ts`（均通过；涉及包 typecheck 通过）。

## 7. 复跑方式

```powershell
node tools/kb-embedding-bench.mjs `
  --model 'C:/Users/<you>/AppData/Roaming/EasyOffice/models/llm/qwen3-embedding-0.6b-q8_0/Qwen3-Embedding-0.6B-Q8_0.gguf' `
  --threads 4 --ngl 0
```

下一步：M1（来源模型替代星标、块级存储、嵌入管线、精确+近似去重）按架构文档与上述阈值实现。