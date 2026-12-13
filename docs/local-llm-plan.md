# 设置 · 大语言模型（API 服务商 / 本地模型）设计方案

> 目标：把设置里的「AI 模型」扩成「大语言模型」，同一页面用两个子标签分开
> **API 服务商**（现有界面原样保留）与**本地模型**（新）。
>
> 已拍板的三点（本版已并入正文）：
>
> 1. **首发只做 Windows**，但代码结构保留 macOS / Linux 的接入位；
> 2. **默认优先使用本地模型**（装了可用的本地模型就优先它）；
> 3. **推荐按机器实际情况**：有无 GPU、显存大小，综合"能否运行 + 输出速度"给结论。
>
> 本文件只写方案，不含实现。

## 一、现状（已核对）

- 设置分区：`SectionId = 'account' | 'aiModel' | 'aiMedia' | 'general' | 'integrations' | 'skills' | 'about'`，
  标签文案键 `setSecAiModel`（现值 `AI 模型` / `AI Model`）。
- `aiModel` 由 `AiModelPane` 渲染：服务商、模型、Key、Base URL、输出上限、思考强度、连接测试、自定义端点表。
- 分区 id `aiModel` 被深链使用（`ai:open-model-settings`），**不能改 id**。
- 仓库中**没有**本地模型运行时代码（无 `local-llm` / `llama` 实现），本方案为新增。
- 可复用的现成能力：`custom` 端点（OpenAI 兼容、回环、可无 key）、`ai:custom-models` 探测、
  `ai:stream`/`ai:chat`、端点级的 `contextWindow` / `maxTokens` / `vision` / `idleTimeoutMs` 声明。
- 文案规则：`strings.ts` 以 `zh` 定义键集，其余 22 语言必须同步；新键要 23 份都加。

## 二、改名与页面结构

### 2.1 改名（只改显示）

| 项             | 现在               | 改为                                                     |
| -------------- | ------------------ | -------------------------------------------------------- |
| 分区标签       | AI 模型 / AI Model | **大语言模型** / **Large Language Model**（22 语言同步） |
| 分区 id        | `aiModel`          | 保持 `aiModel`                                           |
| `aiMedia` 标签 | 生图、媒体与搜索   | 不动                                                     |

### 2.2 两个子标签

```
设置 › 大语言模型
 [ API 服务商 ]  [ 本地模型 ]
```

- **API 服务商**：现 `AiModelPane` 原样搬进 `<AiModelApiPane/>`（字段/顺序/测试行为零改动）；
- **本地模型**：新 `<AiModelLocalPane/>`；
- 子标签状态持久化到 `app-settings.json` 的 `aiModelSubTab`；深链可带 `subtab: 'local'`。

## 三、平台策略（Windows 首发，保留另外两平台）

### 3.1 结构上预留，不做死

| 层         | Windows（首发）                        | macOS（后续）                            | Linux（后续）        |
| ---------- | -------------------------------------- | ---------------------------------------- | -------------------- |
| 运行时来源 | 安装包内置 `Resources/llama/win32-x64` | `darwin-arm64`（Metal 编译进去）         | `linux-x64`          |
| GPU 后端   | CPU 默认；Vulkan 包可选下载            | Metal（系统自带）                        | CPU 默认；Vulkan 包  |
| 硬件探测   | `nvidia-smi` / CIM（AMD、Intel）       | `system_profiler`，统一内存              | `nvidia-smi` / sysfs |
| 支持状态   | **完全支持**                           | 页面显示"即将支持（仅运行时可手动指定）" | 同 macOS             |

实现约定（让后续接入只是填表）：

- 运行时解析按 `platform + arch` 查一张表，找不到就返回"该平台暂无内置运行时"；
- 后端能力表按平台声明（`cpu` 必有；`vulkan`/`cuda`/`metal` 按平台可选）；
- 页面用 `平台能力` 决定显示/置灰，而不是写 `if (win32)` 分支；
- 模型目录与 `local-llm.json` 结构跨平台一致，切平台不需要迁移；
- 验收：Windows 全链路可用；mac/Linux 打开本地页看到明确的"暂不支持/手动指定运行时"提示，不报错、不出现死按钮。

### 3.2 安装包体积

内置 CPU 运行时（整目录，含 DLL）约 +20–40MB；Vulkan 包按需下载（50–100MB），不进安装包。
构建期用固定版本 + sha256 校验 + CI 冒烟（`llama-server --version`）保证依赖闭包完整。

## 四、本地模型页：六张卡

### 4.1 机器性能

CPU（型号、物理/逻辑核）、内存（总量/可用）、GPU（型号 ×N，区分独显与核显）、显存（独显容量；
Apple 标统一内存）、模型盘剩余。

按钮：**重新检测**（3s/探针超时，失败降级"未知"，不阻塞）、**一键基准**（加载最小档位，固定
prompt，测 prefill / decode tok/s 与首 token 秒数，写回机器档案，可重测）。

> 性能测试回答"我的机器多快"；推荐回答"该装哪个"。基准结果优先于估算：同一机型第二次打开
> 直接用实测值。

### 4.2 运行环境与依赖

| 项           | 选项                                                       |
| ------------ | ---------------------------------------------------------- |
| 运行时       | 内置（按平台表解析）/ 自定义可执行路径（含"检测"）         |
| 后端         | CPU（必选）/ Vulkan / CUDA / Metal（按平台与检测结果置灰） |
| 线程数       | 自动（物理核-1）/ 手动                                     |
| GPU 卸载层数 | 自动（99 起按 32→24→16→8→0 回退并缓存）/ 手动              |
| KV 量化      | 关 / q8_0（默认）/ q4_0                                    |
| 显存策略     | 满卸载优先 / 部分卸载 / 仅 CPU                             |
| 网络         | 系统代理（默认）/ 自定义 / 直连                            |
| 目录         | 模型目录、日志目录（可打开；模型目录有内容后锁定）         |
| 环境自检     | 可执行、版本、DLL 依赖闭包、端口占用、杀软拦截提示         |

"自动"项旁显示当前生效值（"自动 → 24 层，已缓存"）。

### 4.3 下载来源

源：自动（国内优魔搭 → 失败回退 HF）/ 魔搭 / HuggingFace / 自定义镜像（仅 https 前缀）；
每源可测连通与延迟；断点续传默认开、失败自动换源一次；sha256 固定校验；同时只跑一个下载
（进度/速度/剩余/取消）；下载前校验磁盘余量（`体积×1.2 + 1GB`）。

### 4.4 上下文与运行参数

上下文 4k/8k/**16k（默认）**/32k/自定义；每轮输出上限 1k–8k（默认 4k）；单轮超时 60–300s
（默认 120s）；视觉输入（默认关）；空闲卸载（关/5–60min）。

这些值写进端点声明：`contextWindow`、`modelProfiles[].maxTokens`、`idleTimeoutMs`、`compat.vision:false`。

### 4.5 推荐：按"能否跑 + 跑多快"综合判定

不再用单一内存分档。**决策顺序：先过"可运行"硬门槛，再按预计输出速度分档，最后在速度可接受的
档位里挑质量最高的。**

#### 第一步：可运行性（硬门槛）

```
可用预算 B =
  独显（NVIDIA/AMD/Intel，Vulkan 或 CUDA） : VRAM×0.85 + RAM×0.35     // 允许部分卸载
  Apple Silicon（统一内存）                : RAM×0.65
  无可用 GPU                              : RAM×0.55
可运行 ⇔ 权重 + KV(目标上下文) + 运行时余量(0.8GB) ≤ B
```

KV 近似（16k，q8）：4B≈0.5–1GB，8B≈1–2GB，14B≈2–4GB，30B-A3B≈3–6GB。
不可运行的直接标"过重"，不给主按钮。

#### 第二步：预计输出速度（决定体验档）

```
GPU 满卸载   : 速度系数 1.0     → ≤8B 快（≥20 tok/s）、14B 可用（8–20）、30B-MoE 可用（10–25）
GPU 部分卸载 : 系数 0.5–0.7     → 每降一档，预计速度按比例扣减
仅 CPU       : 系数 0.1–0.2     → 4B 约 4–8 tok/s；8B 约 3–5；14B 以上视为"不可用/仅离线兜底"
```

速度档与用途绑定（这是"综合推荐"的核心）：

| 预计 decode | 档位标签 | 允许的推荐位置                       |
| ----------- | -------- | ------------------------------------ |
| ≥ 20 tok/s  | 快       | 可做默认推荐（含工具调用/文档编辑）  |
| 8–20 tok/s  | 可用     | 可推荐，但 UI 注明"长文编辑会慢"     |
| 4–8 tok/s   | 勉强     | 只推荐给"偶尔问一句"，不作为默认     |
| < 4 tok/s   | 不建议   | 只在用户手动点"我知道很慢"后允许下载 |

#### 第三步：质量排序与结论

在"可运行且速度 ≥ 可用"的集合里，按参数档从高到低取第一个（同档再比量化：优先 Q4_K_M 体积/质量平衡）。
输出三类结论：

- **推荐**（唯一主推荐，带下载按钮）：可运行 + 速度可接受 + 参数档最高；
- **备选**（列表内其它可运行项，标"更小更快/更大更准"）；
- **不建议**（过重或过慢，折叠显示，说明原因码：`显存不足` / `仅 CPU 太慢` / `上下文不够`）。

推荐理由用**事实码**而非营销话术，例如：
"检测到 RTX 4060 8GB：8B Q4 满卸载约 25–35 tok/s，可做文档编辑；14B 需部分卸载，预计 8–12 tok/s。"

#### 第四步：实测校准

一键基准或首次运行后，把 `(machineId, modelId) → 实测 tok/s` 存进 `overrides`；
下次推荐直接用实测，估算值只作首次兜底。机器变了（换卡/加内存）由"重新检测"清空估算缓存。

### 4.6 优先级（默认：**本地优先**）

| 选项                 | 语义                                                            |
| -------------------- | --------------------------------------------------------------- |
| 仅云端               | 本地只作配置，不参与选择                                        |
| 云端优先             | 选择器默认云端                                                  |
| **本地优先（默认）** | 本地可用（已下载 + 运行时正常）时默认选中本地；否则自动落到云端 |
| 仅本地               | 隐藏云端项（隐私/离线）                                         |

配套：

- **"可用"的判定**要明确，避免升级后把用户卡在"本地没准备好"的状态：
  本地可用 ⇔ `activeModelId` 已下载 + 运行时自检通过。任一不满足 → 默认仍为云端，但页面提示"本地模型尚未就绪"；
- **失败回退**：本地请求失败（未启动/超时/OOM）→ 提示"切换到云端"，一键切换；**不静默换模型**
  （同一 prompt 换模型会产生不同结果）；
- 优先级只影响选择器默认项与排序，**不覆盖用户显式保存的 provider**；
- 离线模式勾选后仅本地 + 已缓存的搜索/媒体可用，其余入口置灰并说明。

### 4.7 测试

1. 运行时自检（可执行/版本/依赖/端口）；
2. 连接测试（`GET /v1/models`，断言 id 匹配；复用 `ai:custom-models`）；
3. 对话冒烟（固定 prompt，显示首 token 秒数、总耗时、输出 tok/s，写档案）。

失败分类：运行时缺失 / 被杀软拦截 / 端口占用 / 显存不足（降到 0 层仍失败）/ 模型文件缺失或校验不符 / 未 listening。

## 五、数据与存储

`userData/local-llm.json`（0600，原子写）：

```jsonc
{
  "version": 1,
  "enabled": false, // 启动时是否自动拉起
  "priority": "local-first", // cloud-only | cloud-first | local-first | local-only
  "offlineMode": false,
  "runtime": {
    "kind": "bundled",
    "execPath": "",
    "backend": "cpu",
    "threads": 0,
    "gpuLayers": "auto",
    "kvQuant": "q8_0",
  },
  "context": 16384,
  "maxOutput": 4096,
  "idleTimeoutMs": 120000,
  "vision": false,
  "idleUnloadMinutes": 0,
  "source": "auto",
  "mirrorBase": "",
  "modelsDir": "<userData>/models",
  "activeModelId": "",
  "platform": { "os": "win32", "arch": "x64", "supported": true },
  "machine": { "probedAt": "", "cpu": {}, "memGB": 0, "gpus": [], "baseline": null },
  "measured": { "qwen3-8b-q4km": { "tokPerSec": 0, "at": "" } },
  "overrides": { "qwen3-8b-q4km": { "ctx": 16384, "gpuLayers": 24 } },
}
```

模型目录：`<modelsDir>/<id>/{<file>.gguf, manifest.json, LICENSE.txt}`。

## 六、与现有 AI 链路的对接

本地服务 = `custom` 端点（`http://127.0.0.1:18321/v1`，仅回环，随机 api-key）。写入时必须带：

| 声明                        | 不写会怎样                 |
| --------------------------- | -------------------------- |
| `vision:false`              | 截图被发给文本模型 → 400   |
| `modelProfiles[].maxTokens` | 全局默认 32768 → 400       |
| `contextWindow`             | 压缩按字节算，16k 模型先爆 |
| 非空 `apiKey`               | `ai:stream` 拒绝空 key     |

端口固定 18321，被占用明确报错并可改（改端口同步重写端点，避免漂移）。

## 七、IPC 契约（主进程 `local-llm.ts`）

`snapshot` / `probe`（进度）/ `benchmark` / `test`（stage: runtime|connect|chat）/
`download` `cancel-download` `remove-model` / `start` `stop` / `set-config` / `pick-dir` /
`open-log` `reveal-models`；事件 `local-llm:progress`、`local-llm:changed`。

## 八、安全与隐私

仅回环监听；随机 api-key 防本机白嫖；下载仅目录条目或 https 镜像前缀，落盘路径必须仍在模型目录内；
无遥测；机器档案/日志只存本地；运行时缺失或被杀软拦截给出确切路径。

## 九、分期与验收

| 阶段   | 内容                                                                | 验收                                                                               |
| ------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **P0** | 改名 + 两个子标签壳 + 本地页骨架（平台能力、空态）                  | 「大语言模型」两标签可切换；API 页与今天完全一致；mac/Linux 显示"暂不支持"而非报错 |
| **P1** | 机器探测（含 GPU/显存）+ 推荐引擎（可运行性→速度档→质量）+ 源连通性 | 8/16/32GB、纯核显/独显/无独显各跑一遍，结论与理由码正确                            |
| **P2** | 下载（续传/校验/进度/取消/换源/磁盘校验）+ 目录管理                 | 断网、限速、取消、磁盘不足、sha 不符各场景正确                                     |
| **P3** | 运行时启停 + 三段测试 + 上下文/输出/超时/vision 写入端点            | 8GB 无独显跑 4B；16GB+8GB 显存跑 8B/16k 完成一次文档编辑                           |
| **P4** | 默认本地优先 + 就绪判定 + 失败回退 + 基准实测写档案                 | 本地就绪时默认选本地；未就绪时默认云端且提示；本地挂了给一键切云端                 |
| **P5** | 运行时进安装包（extraResources）+ 环境自检 + 文档 + CI 冒烟         | 干净 Windows 机器离线可用；日志能定位失败原因                                      |

## 十、明确不做（本期）

- 多模型常驻、请求级路由；
- CUDA 专用包（先 CPU + Vulkan）；
- 模型市场搜索、任意 repo 下载（目录 + 本地导入兜底）；
- 自动评测"云端 vs 本地谁更好"；
- mac/Linux 的实际发布（只保留接入位与"暂不支持"降级）。

## 十一、待补充的细节（实现期确认）

1. Windows 下 Vulkan 包的下载地址与校验（首发可先只出 CPU 版，Vulkan 作为 P5 之后的增量）；
2. 推荐表里各档位的具体 tok/s 区间，需要用真实机器（至少 4 台：无独显 / 6GB / 8GB / 12GB+）校准一次；
3. "仅 CPU 太慢"在 4B 上是否仍值得推荐（取决于你们对"可用"的门槛）。

## 十一·补、已完成的部分（代码位置）

| 内容                                                                                       | 位置                                           |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| 机器档案解析（nvidia-smi / CIM / system_profiler / sysfs，全部纯函数）                     | `packages/local-models/src/hardware.ts`        |
| 推荐引擎（预算 → 可运行性 → 速度档 → 质量排序，实测优先）                                  | `packages/local-models/src/recommend.ts`       |
| 首批目录（Qwen3 4B/8B/14B/30B-A3B，Q4_K_M）                                                | `packages/local-models/src/catalog.ts`         |
| 单测（解析 + 预算 + 速度 + 推荐，21 个）                                                   | `packages/local-models/tests/`                 |
| 主进程探测与 IPC（`local-models:machine` / `reprobe`，3s 超时、失败降级）                  | `apps/shell/src/main/local-models/ipc.ts`      |
| 设置页「本地模型」（机器性能、下载来源、推荐、备选、不建议、下载进度、优先级、四类资源表） | `apps/shell/src/renderer/src/LocalLlmPane.tsx` |
| 下载来源解析（HF / 魔搭 / 镜像 URL 构造 + 纯函数选址）                                     | `packages/local-models/src/sources.ts`         |
| 下载器（复用 `resumable-download.ts`：续传、进度、取消、校验、单队列）                     | `apps/shell/src/main/local-models/download.ts` |
| 设置页文案（zh/en，其余回退英文）                                                          | `apps/shell/src/renderer/src/llm-labels.ts`    |
| 大语言模型分区 + 两个子标签（23 语言文案）                                                 | `SettingsModal.tsx` / `strings.ts`             |

### 12.1 内置运行时怎么来（P5 补充）

```bash
node tools/fetch-llama-runtime.mjs   # 下载到 apps/shell/build/llama/<platform>-<arch>/
node tools/check-llama-runtime.mjs   # CI 冒烟：存在就必须能 --version
```

**已固定版本 b13171**（与三平台资产摘要一并提交，摘要取自 GitHub 发布资产的 digest）：

| 平台         | 资产                                        | 后端                  |
| ------------ | ------------------------------------------- | --------------------- |
| win32-x64    | `llama-b13171-bin-win-vulkan-x64.zip`       | Vulkan（含 CPU 回退） |
| darwin-arm64 | `llama-b13171-bin-macos-arm64.tar.gz`       | Metal                 |
| linux-x64    | `llama-b13171-bin-ubuntu-vulkan-x64.tar.gz` | Vulkan（含 CPU 回退） |

Windows/Linux 选 Vulkan 而不是纯 CPU：一份二进制同时覆盖独显/核显，无 Vulkan 设备时自动回退 CPU，
不用为每种显卡再发一包。

闸门与降级：

- `tools/llama-runtime.json` 记录版本+URL+sha256，**摘要为空或不符即拒绝安装**（自动装未经验证的二进制
  正是本地模型页要避免的供应链问题）；
- 下载走流式写盘，**120 秒无进展即失败**（避免在没有外网的环境里装成"很慢的下载"）；
- electron-builder 只在 `apps/shell/build/llama` 存在时附带该目录；没有也照常出包，设置页退化为
  "请指定 llama-server 路径"。

## 十二、本地模型之间互不冲突（LLM / 语音 / 抠图 / 生图）

四类本地模型将来会同时存在，必须在**第一天就把资源边界定死**，否则后加一类就要迁移。

### 12.1 目录：按 kind 分根

```
<userData>/models/
  llm/<modelId>/        *.gguf + manifest.json + LICENSE.txt
  asr/<modelId>/        语音识别（whisper.cpp 等）
  matting/<modelId>/    抠图 / 去背（ONNX 等）
  image/<modelId>/      生图（sd.cpp 等）
```

- 每类模型**只能**在自己的根下；模型 id 只在本类内唯一（`llm/qwen3-8b` 与 `image/sdxl` 互不影响）；
- 下载器按 kind 校验落盘路径，越界直接拒绝（与宏的 roots 守卫同一原则）；
- 删除 / 清理只作用于本 kind 目录。

### 12.2 端口：一段保留，按 kind 分配

| kind    | 默认端口 | 说明                 |
| ------- | -------- | -------------------- |
| llm     | 18321    | 本方案的本地语言模型 |
| asr     | 18322    | 语音识别             |
| matting | 18323    | 抠图                 |
| image   | 18324    | 生图                 |

- 保留段 `18321–18340`，全部仅绑 `127.0.0.1`；
- 启动前做占用检查：**端口若被另一 kind 占用，明确报"被 <kind> 占用"**，不做静默换端口；
- 用户改端口只影响本 kind，其他 kind 不受影响（配置里按 kind 存）。

### 12.3 运行时：按 kind 注册，互不共享二进制

| kind    | 运行时                         |
| ------- | ------------------------------ |
| llm     | llama.cpp（内置/Metal/Vulkan） |
| asr     | whisper.cpp（后续）            |
| matting | ONNX / SAM 系（后续）          |
| image   | stable-diffusion.cpp（后续）   |

运行时解析器是"按 kind 查表"，每类有自己的可执行路径、依赖 DLL 目录与日志目录；
**不共用同一个进程**，也不共用同一套启动参数。

### 12.4 硬件与下载：一套探测，一个队列

- **硬件探测只做一份**（CPU/内存/GPU/显存/磁盘），四类模型共用同一份机器档案，
  推荐算法各自读同一份预算（避免四套互相矛盾的"你的机器能跑什么"）；
- **下载队列全局只有一个**：同时只跑一个下载，按用户点击先后排队；
  进度事件带 kind，UI 各页只显示自己那一条；
- 缓存与校验按 kind 隔离，一个 kind 的 sha 不符不影响其他 kind。

### 12.5 配置：一个文件，按 kind 分节

`userData/local-models.json`

```jsonc
{
  "version": 1,
  "shared": { "modelsDir": "<userData>/models", "source": "auto", "mirrorBase": "", "proxy": "system" },
  "llm":     { "enabled": false, "priority": "local-first", "context": 16384, "port": 18321, "runtime": {…}, "activeModelId": "" },
  "asr":     { "enabled": false, "port": 18322 },
  "matting": { "enabled": false, "port": 18323 },
  "image":   { "enabled": false, "port": 18324 },
  "machine": { "probedAt": "", "cpu": {}, "memGB": 0, "gpus": [] },
  "measured": { "llm/qwen3-8b-q4km": { "tokPerSec": 0, "at": "" } }
}
```

- `shared` 只有一处：目录、下载源、镜像、代理——四类模型共用；
- 每 kind 一节：自己的端口、运行时、启用状态、当前模型；
- `measured` 的键是 `<kind>/<modelId>`，避免同名模型互相覆盖实测速度。

### 12.6 UI：同一页，按 kind 分卡片

`设置 › 大语言模型 › 本地模型` 用卡片列表呈现：
`LLM（本方案）` / `语音` / `抠图` / `生图`，每张卡片自己的状态、端口、模型与"即将支持"标记。
共享项（目录、下载源、代理、机器档案）放在页面顶部一次，不重复。
