# 图片界面：图层 + 新建画布 + 侧栏重整（方案）

状态：**方案，未写代码**。基于当前代码实测。

## 0. 现状（证据）

| 事实 | 位置 |
|---|---|
| 文档 = **一张源图 + 一串线性 op**，没有图层概念 | `document.ts:25` `type Op = crop \| rotate \| flip \| resize \| adjust \| filter \| mark \| canvas \| straighten \| cutout \| aiCutout` |
| 渲染 = 依次重放 op | `render.ts:185` `renderOps(source, sourceSize, ops, {scale})` |
| 撤销快照 = 参数（无像素） | `App.tsx:66` `DocSnapshot { ops, adjust, filterPreset, filterStrength, strokes }` |
| 侧栏标签与顺序 | `App.tsx:1433` `['history','adjust','filters','mark','image','info']`，默认 `history`（`App.tsx:130`） |
| 「信息」页内容 | `App.tsx:1551`：尺寸/原始/文件大小/格式/调整状态/**EXIF**/标记数/滤镜 |
| 没有「新建画布」 | 打开只有 `openFile`/`openPath`/拖放（`App.tsx:391 load`）；`photo_canvas` op 只是改现有画布尺寸 |
| 顺带发现的小 bug | 状态栏消息渲染了两次（`App.tsx:1602` 与 `1605`） |

## 1. 目标（按你提出的四条）

1. **新建画布**：可建空白画布（尺寸/背景色），不依赖打开文件。
2. **侧栏标签**：删除「信息」；「历史」移到最后；最左为「图层」且为默认页。
3. **图层面板**：新建 / 删除 / 重命名 / 排序 / 显示隐藏 / 锁定 / 复制 / 合并，参考 PS 的图层操作。
4. **图层能真正参与编辑**：调整、滤镜、标记、裁剪、导出都按图层语义工作。

## 2. 数据模型（关键改动）

```ts
// 一层 = 一张位图 + 自己的 op 栈（几何 op 除外，见下）
interface Layer {
  id: string
  name: string
  visible: boolean
  locked: 'none' | 'all' | 'position' | 'alpha'   // 全锁 / 只锁位置 / 锁透明像素
  opacity: number        // 0..1
  blend: BlendMode       // normal | multiply | screen | overlay | darken | lighten | add | difference
  source: HTMLCanvasElement
  sourceSize: Size
  ops: Op[]              // 只含层内 op：adjust / filter / mark / cutout / aiCutout / resize(见下)
}
interface Doc {
  size: Size             // 画布尺寸，所有层共用
  layers: Layer[]        // 自下而上
  activeId: string
  docOps: Op[]           // 画布级 op：crop / rotate / flip / canvas / straighten
}
```

**分层原则（重要）**：

- **画布级 op**（crop / rotate / flip / canvas / straighten / 整图 resize）作用于合成结果，对全部层一起生效 —— 与 PS 的「图像 > 图像旋转 / 画布大小」一致。
- **层内 op**（adjust / filter / mark / cutout / aiCutout）只作用于当前层。
- 这样现有编辑器行为不变：单层时结果与今天逐像素相同（有回归测试兜底）。

### 渲染

```
composite = 透明画布(size)
for layer of layers(自下而上):            # 跳过 !visible
  if layer.ops/图未变 → 用缓存 canvas
  ctx.globalAlpha = layer.opacity
  ctx.globalCompositeOperation = blendToCanvas(layer.blend)
  ctx.drawImage(renderLayer(layer, scale), 0, 0)
composite = applyOps(composite, docOps)   # 画布级 op
```

- 每层渲染结果**按 (layerId, op 引用, scale) 缓存**，拖动滑块时只重算当前层，其它层直接贴缓存（否则 5 层 12MP 会卡）。
- 预览仍沿用 `displayScale`（1200/2400 上限），导出时 `scale=1` 一次。

### 撤销

`DocSnapshot` 改为 `{ layers: Layer[], docOps, activeId }`：层里存的是 canvas **引用**（内容不可变，改动产生新 canvas），所以快照仍然很轻。

## 3. 图层面板（PS 对齐）

| 操作 | 入口 | 说明 |
|---|---|---|
| 新建空白图层 | 面板底部 `＋` | 尺寸=画布，透明 |
| 从文件新建图层 | `＋` 下拉 / 菜单 | 复用现有 `openDialog` 读取 |
| 复制图层 | 右键 / `Ctrl+J` | 复制 source 与 ops |
| 删除图层 | 面板底部垃圾桶 / `Del` | 至少保留一层 |
| 重命名 | 双击名字 | 行内编辑 |
| 显示/隐藏 | 行首眼睛 | 只影响合成 |
| 锁定 | 行内锁图标（点击循环：无 / 全锁 / 锁位置 / 锁透明像素） | 锁住的层不能画、不能调、不能移动 |
| 排序 | 拖拽行 | 自下而上，顶部是最上层 |
| 不透明度 | 面板顶部滑杆 | 0–100% |
| 混合模式 | 面板顶部下拉 | 首版 8 种（正常/正片叠底/滤色/叠加/变暗/变亮/相加/差值） |
| 合并向下 | 右键 / `Ctrl+E` | 当前层与下一层合成一层 |
| 合并可见 | 右键 | 所有可见层合成一层，隐藏层保留 |
| 拼合图像 | 右键 | 全部合成一层（丢失分层，二次确认） |
| 图层缩略图 | 行内 | 每层 40×40 预览，随 op 更新 |
| 画布级 op 提示 | 面板顶部 | 有 docOps 时显示「画布：已裁剪/已旋转」 |

**首版不做**：图层组、智能对象、调整图层、图层蒙版、图层样式、每层独立撤销栈（用全局 undo）。

图层组与蒙版留到后续；蒙版是最大的一个（需要灰度通道 + 绘制模式）。

## 4. 侧栏标签重整

```
今天：历史 | 调整 | 滤镜 | 操作 | 图像 | 信息        （默认 历史）
改成：图层 | 调整 | 滤镜 | 操作 | 图像 | 历史        （默认 图层，历史最右）
```

「信息」页取消，内容分两处安置：

| 原内容 | 新位置 |
|---|---|
| 尺寸 / 原始尺寸 / 文件大小 | 状态栏已有（`App.tsx:1591`），不再重复 |
| 格式 | 状态栏文件名后缀 + 导出对话框 |
| **EXIF（相机/镜头/光圈/快门/ISO…）** | **文件菜单「属性…」对话框**（同一份 `exif.ts` 数据） |
| 调整/标记/滤镜状态 | 各面板自己的状态已经可见（图层行 + 调整面板），不再汇总 |

顺带修掉状态栏消息渲染两次的问题（`App.tsx:1602` / `1605`）。

## 5. 新建画布

**入口**：ribbon「文件」组加 `新建画布…`（在 `打开…` 前），快捷键 `Ctrl+N`；命令总线 id `new-canvas`（AI 可 `run_command`）。

**对话框字段**：

| 字段 | 默认 |
|---|---|
| 宽 × 高（px） | 1920 × 1080 |
| 常用尺寸预设 | 1920×1080 / 1080×1080 / 1200×1600 / 2480×3508(A4@300dpi) / 800×600 |
| 背景 | 透明（棋盘格）/ 白色 / 自定义色 |
| 分辨率 | 仅记录（导出不改像素） |

新建后：`file = null`（未命名文档）、`layers = [背景层]`、`docOps = []`、历史首行「新建 1920×1080」。
导出时若 `file == null`，文件名默认 `未命名.png`，导出成功后提示可另存。

需要处理的既有假设：`file.size`/EXIF/`suggestedName` 都假设有文件（`App.tsx:1128` 附近），新建画布后要走空值分支。

## 6. AI 与命令总线（保持「一句话能操作」）

新增命令（进 `IMAGE_COMMANDS`，自动被 `list_commands`/`run_command` 覆盖）：

`new-canvas`、`layer-new`、`layer-duplicate`、`layer-delete`、`layer-merge-down`、`layer-merge-visible`、`layer-flatten`、`layer-up`、`layer-down`、`layer-toggle-visible`、`layer-toggle-lock`、`layer-opacity`、`layer-blend`。

新增工具（`ai-skill.ts`，与 UI 同一条命令路径）：

| 工具 | 参数 |
|---|---|
| `photo_layer` | `action: new\|duplicate\|delete\|mergeDown\|mergeVisible\|flatten\|up\|down`，`index?` |
| `photo_layer_state` | `index`, `visible?`, `locked?`, `opacity?`, `blend?`, `name?` |
| `photo_new_canvas` | `width`, `height`, `background: 'transparent'\|'white'\|#RRGGBB` |

`photo_info` 增加 layers 概览（层数、当前层、每层 name/visible/opacity/blend），让模型知道自己在哪一层。
覆盖率门禁（`npm run check:ai-coverage`）自动把图片新命令计入，缺通路即失败。

## 7. 分阶段（每阶段可独立验收）

| 阶段 | 内容 | 风险 | 预估 |
|---|---|---|---|
| **P1 模型与渲染** | `Layer`/`Doc` 模型、合成渲染 + 每层缓存、撤销快照改 layers、单层行为不变（回归 88 单测） | **最高**：动的是渲染核心 | 2–3 轮 |
| **P2 图层面板** | 列表 + 缩略图 + 选择/显隐/锁定/改名/拖排/上下移/复制/删除/合并三件套 | 中 | 2 轮 |
| **P3 每层属性** | 不透明度 + 8 种混合模式 | 低（canvas `globalCompositeOperation`） | 0.5 轮 |
| **P4 新建画布** | 命令 + 对话框 + 未命名文档分支 | 低 | 1 轮 |
| **P5 侧栏重整** | 标签顺序、删信息、EXIF 进属性对话框、状态栏重复消息 | 低 | 0.5 轮 |
| **P6 AI/命令总线** | `photo_layer*` 工具 + 命令 id + `photo_info` 扩展 + 门禁 | 低 | 1 轮 |
| **P7 验收** | 单测（模型/合成/混合/锁）+ e2e（新建画布、增删层、拖排、合层、导出合成、AI 一句话加层） | — | 1 轮 |

顺序建议：**P5（最小、立刻可见）→ P4 → P1 → P2 → P3 → P6 → P7**。先做用户马上能感受到的两项，再做核心重构。

## 8. 验收清单（做到即勾）

- [ ] 文件 → 新建画布：1920×1080 白色 → 画布出现，可直接画标记，导出 PNG 正常
- [ ] 新建空白层 → 在上面画一笔 → 关掉该层眼睛，笔画消失、底层不变
- [ ] 锁定的层：画笔无反应、滑块无反应、拖动排序仍可用
- [ ] 拖动改层序 → 合成结果随之变化
- [ ] 不透明度 50% / 正片叠底：与 PS 同图观感一致（截图对比）
- [ ] 合并向下 / 合并可见 / 拼合图像 各一次，结果正确且可撤销
- [ ] 裁剪 / 旋转：**全部层**一起变；调整 / 滤镜：**只影响当前层**
- [ ] 侧栏：图层在最左且为默认；历史在最右；无「信息」页；EXIF 在文件 → 属性
- [ ] 一句话：「新建一个 800×600 白色画布，再加一层，在上面写标题」→ AI 完成
- [ ] `npm run check:ai-coverage` 通过

## 9. 需要你先定的三点

1. **图层组**要不要进首版？（不做可省 1–2 轮）
2. **图层蒙版**要不要？（PS 核心，但需要灰度通道 + 新绘制模式，约 2–3 轮）
3. **新建画布的尺寸单位**：只 px，还是也要 mm/cm + DPI（印刷用途）？
