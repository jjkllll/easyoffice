# 主安装包内置运行时与默认模型设计（防回归约束）

- 状态：已生效（2026-12-28）
- 适用范围：EasyOffice 桌面端主安装包（Windows / macOS / Linux 各自对应本平台安装包）
- 关联实现：`apps/shell/electron-builder.cjs`、`tools/bundled-models.json`、`tools/stage-bundled-models.mjs`、`apps/shell/src/main/voice-ipc.ts`、`apps/image/src/main/image-main.ts`
- 防回归测试：`apps/shell/tests/bundled-models.test.ts`、`apps/shell/tests/bundled-voice-model.test.ts`、`apps/image/tests/bundled-model.test.ts`

## 1. 决策

主安装包采用「运行时环境全内置，模型权重只内置一个抠图模型和一个默认语音输入模型」：

| 类别         | 随主安装包内置                                  | 不内置                                                 |
| ------------ | ----------------------------------------------- | ------------------------------------------------------ |
| LLM 运行时   | `resources/llama/<platform>-<arch>/`            | LLM 权重（Qwen3-4B、Kev-4B、Embedding 等）全部按需下载 |
| 生图运行时   | `resources/sd/<platform>-<arch>/`               | 图片生成模型（SD1.5 等）和文字解码器全部按需下载       |
| 抠图运行时   | `resources/onnx/`                               | —                                                      |
| 语音运行时   | `resources/voice-runtime/`                      | —                                                      |
| 抠图模型     | 仅 `u2netp.onnx`（约 4.4 MB）                   | 其他抠图模型                                           |
| 语音输入模型 | 仅 `paraformer-stream-zh-en`（int8，约 226 MB） | 其他语音模型、`.part` 残留、旧模型                     |

产品目标：语音输入与抠图开箱即用；LLM/图片模型保持按需下载，避免安装包膨胀到数 GB。
产品范围明确为「不是所有模型权重，只是 LLM 的运行时环境、生图的运行时环境、抠图一个模型和语音输入一个模型；不同系统使用不同安装包」。

## 2. 固定清单与完整性校验

清单唯一来源为 `tools/bundled-models.json`，构建时必须与以下值一致（更改任何一个都必须同步更新清单、本设计文档和防回归测试）：

| 文件                                              |      字节数 | SHA-256                                                            |
| ------------------------------------------------- | ----------: | ------------------------------------------------------------------ |
| `matting/u2netp.onnx`                             |   4,574,861 | `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8` |
| `voice/paraformer-stream-zh-en/encoder.int8.onnx` | 165,462,184 | `81a70226a8934e6ed92aa1d4fc486b428b5398e2f2619ed4897b7294cab90e9a` |
| `voice/paraformer-stream-zh-en/decoder.int8.onnx` |  71,664,561 | `f3cca9f77bb9d93c8fcbfb63ae617b6b1ee96818df3aa3b151c40658fe38594f` |
| `voice/paraformer-stream-zh-en/tokens.txt`        |      75,756 | `59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6` |

### 来源与暂存方式

1. 应用内下载/导入后的模型位于用户目录（Windows: `%APPDATA%\EasyOffice`；macOS: `~/Library/Application Support/EasyOffice`；Linux: `~/.config/EasyOffice`）：
   - 抠图模型：`models/u2netp.onnx`
   - 语音模型：`voice-models/paraformer-stream-zh-en/`
2. 打包前执行：

       node tools/stage-bundled-models.mjs

   脚本优先从清单列出的文件路径复制（本机已下载的模型），不存在时按清单里的固定 URL 下载；无论来源如何，都必须匹配清单中的大小和 SHA-256，否则失败。脚本不会复制 `.part`、其他语音模型或多余文件。`apps/shell/build/models/` 已加入 `.gitignore`，大权重不提交到 Git。
   需要指定来源时可加 `--source <EasyOffice userData 目录>`；仅检查不使用网络/不复制用 `--check`。

3. `electron-builder.cjs` 在配置加载时读取 `tools/bundled-models.json`，并把：

   - `build/models/matting` 复制到 `resources/models/matting`
   - `build/models/voice` 复制到 `resources/models/voice`

   作为所有平台共用的 `extraResources`。

4. `beforePack` 调用 `assertBundledModels()`：任何内置文件缺失、字节数不符、SHA-256 不符，或语音目录出现清单外文件，都会让打包直接失败并提示重新执行暂存脚本。禁止以「可选」方式绕过此检查。

## 3. 运行时解析顺序

### 抠图模型（`apps/image/src/main/image-main.ts`）

1. 先看用户目录 `userData/models/<id>.onnx`；若文件存在且大小达到 `minBytes`，视为用户下载/导入副本（可删除、可覆盖）。
2. 否则查找随包只读路径：
   - 打包版：`process.resourcesPath/models/matting/<id>.onnx`
   - 开发版：`<appPath>/build/models/matting/<id>.onnx`（或 `../../build/...`）
3. 随包模型状态 `AiModelStatus.bundled = true`，界面显示「内置」，隐藏「删除模型」；用户下载的副本仍可删除，删除后自动回退到内置模型。
4. 不允许向安装目录写入/删除模型文件；所有用户操作只作用于用户目录。

### 语音模型（`apps/shell/src/main/voice-ipc.ts`、`voice-engine.ts`、`streaming-session.ts`）

1. 用户已安装或导入的 `userData/voice-models/<id>/` 优先。
2. 若用户目录缺失或文件不完整，则查找随包只读路径：
   - 打包版：`process.resourcesPath/models/voice/<id>/`
   - 开发版：`<appPath>/build/models/voice/<id>/`
3. 语音识别（`resolveLocalModel` / `transcribeLocally` / `preloadLocalEngine` / `LocalStreamingSession.start`）均接受可选的内置回退根目录；只有用户目录和随包目录都不可用时才报「未安装 / 文件不完整」。
4. `VoiceModelState.bundled = true` 时表示当前可用文件来自内置资源；界面不提供删除按钮。`voiceDelete` 只删除用户目录副本，若内置仍可用则不取消当前模型选择。

## 4. 跨平台约定

- 模型权重本身与操作系统无关；上面的两个模型目录在三个平台安装包中都相同。
- 平台相关内容是运行时环境：`llama`、`sd`、`onnx`、`voice-runtime`，必须按目标系统/架构分别抓取并打入各自安装包（由现有 `tools/fetch-llama-runtime.mjs`、`tools/sd-runtime.json` 和 `electron-builder.cjs` 的 `voiceRuntimeResources` 负责）。
- 不允许把 Windows 运行库装进 macOS/Linux 包，反之亦然；每个平台的安装包必须包含该平台运行库 + 本文档固定的模型文件。
- 构建产物体积预期：当前应用本体约 1.24 GB（含运行时），额外加入约 4.4 MB + 226 MB 模型，属于可接受范围。

## 5. 防后续篡改规则

以下约束是产品决策，不是可随意删除的优化项：

1. 不得移除主安装包中的 `u2netp` 抠图模型或 `paraformer-stream-zh-en` 语音模型。
2. 不得把其他 LLM/图片/语音权重加入主安装包；需要额外离线模型时，另做可选模型包，并单独更新本文档与清单。
3. 不得把用户目录的模型目录整体打包：`active.json`、`.llm-key`、`.part`、缓存、重复模型目录、用户配置都不能进入安装包。
4. 修改内置模型版本/文件/路径时，必须同时：
   - 更新 `tools/bundled-models.json`（字节数 + SHA-256）
   - 更新本节与第 2 节表格
   - 更新 `tools/stage-bundled-models.mjs` 来源路径（如结构变化）
   - 运行 `node tools/stage-bundled-models.mjs` 重新暂存
   - 通过 `apps/shell/tests/bundled-models.test.ts` 与 `apps/image/tests/bundled-model.test.ts`、`apps/shell/tests/bundled-voice-model.test.ts`
5. 保留 `beforePack` 的 `assertBundledModels()`；不得改成警告或静默跳过。
6. 保留用户目录覆盖 + 随包只读回退的解析顺序；不得把内置模型复制/写入到安装目录后再运行。

## 6. 验证命令

    node tools/stage-bundled-models.mjs --check
    npx vitest run apps/shell/tests/bundled-models.test.ts apps/shell/tests/bundled-voice-model.test.ts apps/image/tests/bundled-model.test.ts
    npm run typecheck -w @easyoffice/shell
    npm run typecheck -w @easyoffice/image
    npm run build:all
    npm run dist:win -w @easyoffice/shell

打包完成后检查：

    resources/models/matting/u2netp.onnx
    resources/models/voice/paraformer-stream-zh-en/{encoder.int8.onnx,decoder.int8.onnx,tokens.txt}
    resources/llama/...  resources/sd/...  resources/onnx/...  resources/voice-runtime/...

## 7. 非目标

- 不内置 LLM 权重、图片生成权重、文字解码器、额外语音模型或额外抠图模型。
- 不内置任何用户配置（`active.json`、API Key 等）。
- 不承诺模型包能替代在线下载/可选的完整离线模型包；完整离线部署走独立的模型包方案。

## 8. 默认语音输入与内置抠图列表（2026-12-28）

为避免默认体验被后续改动悄悄回退，以下默认值和界面规则固定下来，并由测试守护：

### 8.1 语音输入默认值（`packages/ai-provider/src/voice-settings.ts`）

`defaultAiVoiceSettings()` 固定为：

| 字段 | 默认值 | 设置页显示 |
|---|---|---|
| `version` | `2` | 默认值版本号，用于一次性迁移 |
| `enabled` | `true` | 启用语音输入：开 |
| `engine` | `'local'` | 引擎：本地模型 |
| `local.modelId` | `DEFAULT_VOICE_MODEL_ID`（`paraformer-stream-zh-en`，即内置语音模型） | 当前模型：打包模型 |
| `input.mode` | `'streaming'` | 输出方式：实时（流式） |
| `input.autoStart` | `true` | 自动开启语音：开 |
| `input.continuous` | `true` | 持续监听：开 |
| `input.autoCommit` | `true` | 断句后自动发送：开 |
| `input.idleSleepMin` | `3` | 空闲休眠（分钟） |
| `local.preloadModel` | `false` | 启动时预加载模型：关 |

行为约定：

- 应用启动不会自动开始录音；语音会话的开启/关闭由用户在界面上点击输入框的麦克风图标控制（点击开始，再次点击停止并冲刷最后一句）。`autoStart` 开启时，聚焦输入框仍会触发一次听写（这是该开关的语义），但不会依赖应用启动自动开启。
- 旧版本（`version < 2`）保存的工厂默认值（关闭、cloud、whole、autoStart/continuous/autoCommit 为 false、空模型）在首次读取时迁移到上表默认值一次；`version >= 2` 后用户显式选择保持不变。
- 由于默认 `local.modelId` 指向内置语音模型，语音输入在只安装了主安装包的机器上无需下载即可使用（见第 8.2 节与 `voice-ipc.ts` 的内置回退）。
- 防回归测试：`packages/ai-provider/tests/voice-settings.test.ts` 必须断言上表默认值以及旧配置的一次性迁移。

### 8.2 设置 › 本地模型 › 抠图模型列表

- `local-models:matting-list` 必须通过 `activeMattingModel()`（`apps/shell/src/main/local-models/matting-model.ts`）解析模型，而不是只看 `userData/models`。
- 当用户目录没有可用副本、而安装包内置了 `resources/models/matting/u2netp.onnx` 时，列表必须显示该模型、`ready: true`、`bundled: true`、体积约 4 MB；界面显示「已安装」，并且不提供删除内置模型的按钮。
- `local-models:matting-infer` 同样通过 `activeMattingModel()` 选择实际权重（用户副本优先，内置回退），保证设置页与图片编辑器使用同一份模型。
- `matting-remove` 只删除用户目录副本；删除后若内置模型仍可用，列表仍显示可用且状态切换为内置。
- 防回归测试：`apps/shell/tests/bundled-matting-model.test.ts` 必须覆盖「无用户副本时选内置」「用户副本完整时优先用户」「用户副本不完整时回退内置」。

### 8.3 防篡改

1. 不得把 `defaultAiVoiceSettings()` 改回关闭、cloud 或空模型；如产品要改默认值，必须递增 `version` 并在 `normalizeAiVoiceSettings` 写入对应的迁移规则，同时更新本节与 `voice-settings.test.ts`。
2. 不得移除 `autoStart/continuous/autoCommit` 的默认 true。
3. 不得让 `local-models:matting-list` 重新退化为只读 `userData/models`；内置模型必须在设置列表里可见。
4. 不得把内置抠图/语音模型复制进用户目录后再显示；只读回退规则见第 3 节。
