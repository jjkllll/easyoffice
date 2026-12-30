# Windows 原生运行时依赖设计（防回归约束）

- 状态：已生效（2026-12-28）
- 适用范围：Windows 安装包中的 llama-server、sd-server、CPU 扣图 onnxruntime 子进程
- 关联实现：`apps/shell/src/main/native-env.ts`、`apps/shell/electron-builder.cjs`、`tools/windows-runtime-deps.json`、`tools/stage-windows-runtime-deps.mjs`、`apps/shell/src/main/local-models/runtime.ts`、`apps/shell/src/main/local-image/runtime.ts`、`apps/shell/src/main/local-video/runtime.ts`、`apps/shell/src/main/local-models/cutout-cpu.ts`
- 防回归测试：`apps/shell/tests/windows-runtime-deps.test.ts`、`apps/shell/tests/local-models-runtime.test.ts`

## 1. 问题背景

2026-12-28 在另一台 Windows 电脑上启动本地决策模型时出现：

```
Error invoking remote method 'local-models:runtime-start':
Error: llama-server exited with code 3221225781
```

`3221225781` 即 `0xC0000135`（`STATUS_DLL_NOT_FOUND`）。随包 llama.cpp 的 Windows 构建是 MSVC 二进制，启动即依赖
`VCRUNTIME140.dll`、`MSVCP140.dll`、`VCRUNTIME140_1.dll`；Vulkan 后端还依赖 `vulkan-1.dll`。干净 Windows 没有
Visual C++ 2015-2022 运行库（其他应用常常顺手装过，所以只在部分机器暴露），于是进程在进入 main 前直接以
`0xC0000135` 退出。

同一问题也影响：

- `sd-server` / `stable-diffusion.dll`：需要 `MSVCP140.dll`、`MSVCP140_CODECVT_IDS.dll`、`VCRUNTIME140.dll`、`VCRUNTIME140_1.dll`、`vulkan-1.dll`；
- 抠图 onnxruntime（utility process）：需要 `MSVCP140.dll`、`MSVCP140_1.dll`、`MSVCP140_ATOMIC_WAIT.dll`、`VCRUNTIME140.dll`、`VCRUNTIME140_1.dll`；
- 语音 sherpa-onnx 当前不依赖这些 DLL（保持不打包多余内容）。

## 2. 解决方式

### 2.1 随安装包携带 DLL

固定清单在 `tools/windows-runtime-deps.json`：

- `concrt140.dll`
- `msvcp140.dll`
- `msvcp140_1.dll`
- `msvcp140_2.dll`
- `msvcp140_atomic_wait.dll`
- `msvcp140_codecvt_ids.dll`
- `vcruntime140.dll`
- `vcruntime140_1.dll`
- `vulkan-1.dll`

暂存命令：

    node tools/stage-windows-runtime-deps.mjs

- MSVC DLL 默认从 `%SystemRoot%\System32` 复制（msvcp/vcruntime 是微软允许随应用分发的 redistributable）；
- `vulkan-1.dll` 优先取 `node_modules/electron/dist/vulkan-1.dll`（Electron 已随包携带的加载器），缺失时回退 System32；
- 目标目录 `apps/shell/build/win-runtime/` 已加入 `.gitignore`，不提交二进制；
- `electron-builder.cjs` 把 `build/win-runtime` 放入 **win.extraResources** 的 `win-runtime`；
- 暂存脚本使用宿主 System32 中与当前进程架构匹配的 DLL；`EASYOFFICE_WIN_ARM64=1` 构建 ARM64 安装包时必须在 arm64 Windows 宿主机执行，脚本会在架构不匹配时直接失败，避免把 x64 DLL 打进 ARM64 包；
- `beforePack` 的 `assertWindowsRuntimeDeps()` 在 Windows 打包时校验清单内每个 DLL 存在，缺失则打包失败；
- `.github/workflows/release.yml` 在打包前自动执行暂存脚本。

### 2.2 让子进程找到这些 DLL

Windows 不会把 `resources/win-runtime` 自动加入 DLL 搜索路径，所以 `native-env.ts` 提供：

- `windowsRuntimeDllDirs()`：按候选顺序定位打包版 `resources/win-runtime` / 开发版 `build/win-runtime`；
- `nativeRuntimeEnv()`：复制当前进程环境，并把该目录前插到 PATH。

所有启动本机原生进程的位置都必须传入该环境：

| 位置                         | 子进程                                                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `local-models/runtime.ts`    | `llama-server --version`、`llama-server`                                                                          |
| `local-image/runtime.ts`     | `sd-server --list-devices` / `--help` / 生成进程                                                                  |
| `local-video/runtime.ts`     | `sd-server` 视频进程                                                                                              |
| `local-models/cutout-cpu.ts` | `utilityProcess.fork` 抠图 worker（同时把 DLL 复制到已有 `userData/ort` 的 onnxruntime bin 目录，兼容老用户目录） |

这样即使使用用户自己下载的 llama/sd 运行时（不含 VC DLL），以及老版本留下的 `userData/ort`，也能加载成功。

### 2.3 错误可读性

`local-models/runtime.ts` 的 `describeRuntimeExit()` 将 Windows 退出码转成十六进制并给出原因：

- `0xC0000135`：缺少运行库 DLL（提示确认 `resources/win-runtime`）
- `0xC000007B`：DLL 架构不匹配/镜像损坏
- `0xC0000139`：DLL 入口点缺失（运行库过旧）
- `0xC000001D`：CPU 不支持该指令集
- `0xC0000005`：访问冲突

同时去掉了此前 `llama-server exited with code X (llama-server exited with code X)` 的重复拼接。

## 3. 防篡改规则

1. 不得从 `win.extraResources` 或 `tools/windows-runtime-deps.json` 删除任何 DLL；缺失会使干净 Windows 再次出现 0xC0000135。
2. 新增原生 Windows 子进程必须走 `nativeRuntimeEnv()`；不得直接 `spawn` 而不带该环境。
3. 不得把 Windows DLL 放进 macOS/Linux 安装包；该资源只挂载在 `win.extraResources`。
4. 不得依赖用户机器预装 VC++ Redistributable；安装包本身必须自包含。
5. 修改 DLL 清单或暂存来源时，同步更新本文档、`tools/windows-runtime-deps.json`、`beforePack` 断言与 `apps/shell/tests/windows-runtime-deps.test.ts`。

## 4. 验证命令

    node tools/stage-windows-runtime-deps.mjs --check
    npx vitest run apps/shell/tests/windows-runtime-deps.test.ts apps/shell/tests/local-models-runtime.test.ts
    npm run typecheck -w @easyoffice/shell
    npm run build -w @easyoffice/shell
    npm run dist:win -w @easyoffice/shell

打包后确认：

    resources/win-runtime/{msvcp140.dll,vcruntime140.dll,vcruntime140_1.dll,vulkan-1.dll,...}
    resources/llama/win32-x64/llama-server.exe
    resources/sd/win32-x64/sd-server.exe
    resources/onnx/node_modules/onnxruntime-node/
