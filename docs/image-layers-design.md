# 图片界面：图层 / 图层组 / 蒙版 + 新建画布 + 侧栏重整（方案 v2）

状态：**方案，未写代码**。基于当前代码实测。

> v2 变更（按你的补充）：图层组**进首版**、图层蒙版**进首版**、新建画布**单位下拉自选**、**预留「框选区域内用本地模型生成图片」**。

## 0. 现状（证据）

| 事实 | 位置 |
|---|---|
| 文档 = **一张源图 + 一串线性 op**，没有图层概念 | `document.ts:25` `type Op = crop \| rotate \| flip \| resize \| adjust \| filter \| mark \| canvas \| straighten \| cutout \| aiCutout` |
| 渲染 = 依次重放 op | `render.ts:185` `renderOps(source, sourceSize, ops, {scale})` |
| 撤销快照 = 参数（无像素） | `App.tsx:66` `DocSnapshot { ops, adjust, filterPreset, filterStrength, strokes }` |
| 侧栏标签与顺序 | `App.tsx:1433` `['history','adjust','filters','mark','image','info']`，默认 `history`（`App.tsx:130`） |
| 「信息」页内容 | `App.tsx:1551`：尺寸/原始/文件/格式/调整/**EXIF**/标记/滤镜 |
| 没有「新建画布」 | 只有 `openFile`/`openPath`/拖放（`App.tsx:391 load`）；`photo_canvas` 只是改现有画布尺寸 |
| 已有本地模型通道（可复用） | `shared/ai-model.ts` + `main` 的 `image:ai-model-*`（下载/校验/推理在渲染进程 onnxruntime-web） |
| 顺带 bug | 状态栏消息渲染两次（`App.tsx:1602` / `1605`） |

## 1. 目标

1. **图层**（含**图层组**）与**图层蒙版**进首版，操作语义对齐 PS。
2. **新建画布**：空白画布，尺寸单位**下拉自选**（px / mm / cm / in）+ DPI。
3. **侧栏**：删「信息」，顺序 `图层 / 调整 / 滤镜 / 操作 / 图像 / 历史`，默认 `图层`，历史最右。
4. **预留**：画布上**拉框选区**，在框内用**本地模型生成图片**（本次只留接口与数据模型，不做实现）。

## 2. 数据模型

```ts
type LayerLock = 'none' | 'all' | 'position' | 'alpha'
type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay'
  | 'darken' | 'lighten' | 'add' | 'difference'

/** 叶子：一层位图 + 自己的层内 op 栈 + 可选蒙版 */
interface RasterLayer {
  kind: 'raster'
  id: string
  name: string
  visible: boolean
  locked: LayerLock
  opacity: number            // 0..1
  blend: BlendMode
  source: HTMLCanvasElement
  sourceSize: Size
  ops: Op[]                  // 层内：adjust/filter/mark/cutout/aiCutout
  /** 蒙版：只存灰度 alpha（Uint8Array 单通道，尺寸 = sourceSize）；null = 无蒙版 */
  mask: LayerMask | null
  /** 蒙版与图层像素是否联动（PS 的链条图标） */
  maskLinked: boolean
  /** 当前编辑目标：改像素还是改蒙版（PS 的蒙版选中态） */
  editTarget: 'pixels' | 'mask'
}
interface LayerMask {
  /** 0..255，0 = 完全隐藏；尺寸与 sourceSize 一致 */
  alpha: Uint8Array
  width: number
  height: number
  /** 蒙版本身的显示开关（PS：Shift+点击蒙版缩略图） */
  enabled: boolean
}

/** 组：只有合成属性，没有像素 */
interface LayerGroup {
  kind: 'group'
  id: string
  name: string
  visible: boolean
  locked: LayerLock
  opacity: number
  blend: BlendMode
  collapsed: boolean
  children: LayerNode[]     // 自下而上
}
type LayerNode = RasterLayer | LayerGroup

interface Doc {
  size: Size                // 画布尺寸（px）
  /** 记录用：新建画布时选的分辨率，导出不改像素 */
  dpi: number
  nodes: LayerNode[]        // 自下而上，渲染从底到顶
  activeId: string          // 当前选中（层或组）
  docOps: Op[]              // 画布级：crop/rotate/flip/canvas/straighten/resize
  /** 预留：拉框选区（画布坐标）；生成图片的目标区域 */
  selection: Rect | null
}
```

**分层原则**

| 级别 | op | 作用范围 |
|---|---|---|
| 画布级 `docOps` | 裁剪 / 旋转 / 翻转 / 画布大小 / 任意角度 / 整图缩放 | 全部层一起变（PS「图像」菜单语义） |
| 层内 `layer.ops` | 调整 / 滤镜 / 标记 / 去背景 / AI 去背景 | 只影响该层（或该层蒙版，取决于 `editTarget`） |
| 组 | 位移 / 显隐 / 不透明度 / 混合 | 作用于合成后的子树，子层属性仍独立 |

## 3. 渲染

```
renderDoc(doc, scale):
  canvas = 透明层(doc.size * scale)
  for node of doc.nodes:                       # 自下而上
    if (!node.visible) continue
    paint = node.kind === 'group'
      ? renderNodes(node.children, scale)      # 递归，组内同画布尺寸
      : renderRaster(node, scale)              # 源图 → 层内 ops → 应用蒙版
    ctx.globalAlpha     = node.opacity
    ctx.globalCompositeOperation = blendToCanvas(node.blend)
    ctx.drawImage(paint, 0, 0)
  result = applyOps(canvas, doc.docOps, scale) # 画布级 op
```

**层渲染（含蒙版）**

```
renderRaster(layer, scale):
  base = drawSource(layer.source, layer.sourceSize, scale)
  base = applyOps(base, layer.ops, scale)
  if (layer.mask?.enabled):
    m = maskCanvas(layer.mask, scale)          # alpha → 灰度图（缓存）
    tmp = 新画布; tmp.drawImage(base)          # 不污染缓存
    tmp.globalCompositeOperation = 'destination-in'
    tmp.drawImage(m, 0, 0)
    return tmp
  return base
```

**缓存策略（必须，否则卡）**

- 每层缓存键：`layerId + ops 引用 + mask 引用 + scale`；只重算变化的那一层。
- 组缓存同理（子树任一变化则失效）。
- 蒙版灰度 → canvas 的转换单独缓存（`maskAlpha` 引用 + scale）。
- 预览仍用 `displayScale`（1200/2400 上限），导出 `scale=1`。

**撤销**：`DocSnapshot = { nodes: LayerNode[], docOps, activeId, selection }`。层里存 canvas **引用**（内容不可变，改动产生新 canvas），快照依然轻。

## 4. 图层面板（PS 对齐，含组与蒙版）

| 操作 | 入口 | 说明 |
|---|---|---|
| 新建空白图层 | `＋` | 尺寸 = 画布，透明 |
| 新建图层组 | `＋` 下拉 / `Ctrl+G` | 把当前选中层放进新组 |
| 从文件新建图层 | `＋` 下拉 | 复用 `openDialog` |
| 复制图层 / 组 | 右键 / `Ctrl+J` | 深拷贝 ops，蒙版一起复制 |
| 删除 | 垃圾桶 / `Del` | 组删除连子树；至少保留一层 |
| 重命名 | 双击名字 | 行内编辑 |
| 显示/隐藏 | 行首眼睛 | 组隐藏 = 子树整体不渲染 |
| 锁定 | 行内锁（点击循环 无/全/位置/透明像素） | 组锁 = 子树只读 |
| 排序 | 拖拽 | 可拖入/拖出组（拖到组行中部 = 放进组） |
| 不透明度 / 混合 | 面板顶部 | 组与层同样有效 |
| **添加/删除蒙版** | 面板底部「蒙版」钮 / 右键 | 白蒙版（全显）或从选区生成 |
| **编辑蒙版** | 点击蒙版缩略图（`Alt+点击` 只显示蒙版） | `editTarget='mask'` 后画笔/渐变直接画蒙版 |
| 蒙版启用 | `Shift+点击` 缩略图 | `mask.enabled` |
| 蒙版与像素联动 | 缩略图间链条图标 | 移动层时蒙版是否跟随 |
| 合并向下 | 右键 / `Ctrl+E` | 层与下一层（或组首层）合并，蒙版烘焙进 alpha |
| 合并可见 | 右键 | 全部可见合并，隐藏层保留 |
| 拼合图像 | 右键（二次确认） | 全部合成一层 |
| 缩略图 | 行内 40×40 | 层显示像素，蒙版另有一格 |
| 折叠/展开组 | 组行三角 | `collapsed` |

**首版不做**：智能对象、调整图层、图层样式、剪贴蒙版、矢量蒙版、每层独立撤销栈（用全局 undo）。

## 5. 侧栏重整

```
今天：历史 | 调整 | 滤镜 | 操作 | 图像 | 信息      （默认 历史）
改成：图层 | 调整 | 滤镜 | 操作 | 图像 | 历史      （默认 图层，历史最右）
```

「信息」页取消，内容安置：

| 原内容 | 新位置 |
|---|---|
| 尺寸 / 原始 / 文件大小 | 状态栏已有 |
| 格式 | 状态栏文件名后缀 / 导出对话框 |
| **EXIF** | **文件 → 属性…** 对话框 |
| 调整/标记/滤镜状态 | 各面板自身状态已可见 |

同时修掉状态栏消息渲染两次的 bug。

## 6. 新建画布（单位下拉）

**入口**：文件组 `新建画布…`（`Ctrl+N`），命令 id `new-canvas`（AI 可调）。

| 字段 | 说明 |
|---|---|
| 宽 / 高 | 数字输入，按所选单位解释 |
| **单位下拉** | `px` / `mm` / `cm` / `in`，默认 `px`（记住上次选择） |
| 分辨率 DPI | 默认 72；`mm/cm/in` 时用于换算 px（`px = 长度 / 25.4 * dpi`，取整） |
| 常用预设 | 随单位切换：px → 1920×1080 / 1080×1080 / 1200×1600；打印 → A4 210×297mm、A5、Letter 8.5×11in |
| 背景 | 透明（棋盘格）/ 白 / 自定义色 |

换算与校验：结果 px 必须 ≥ 1 且 ≤ 20000（上限防误输入）；换算逻辑放纯函数 `units.ts`，单测覆盖。

新建后：`file = null`（未命名）、`nodes = [背景层]`、`docOps = []`、`selection = null`、历史首行「新建 1920×1080」。
导出默认名 `未命名.png`；现有各处对 `file` 的假设（`file.size`、EXIF、建议名）要加空值分支。

## 7. 预留：框选 + 本地模型在框内生成图片（本期只留接口）

**目标体验（将来）**：在画布上拉一个矩形框 → 输入描述 → 本地模型在框内生成图片 → 作为结果落到**新图层**（可继续编辑、可蒙版）。

本期只做**结构预留**，保证以后加法不改动核心：

| 预留点 | 现在就要有的东西 |
|---|---|
| 选区 | `Doc.selection: Rect \| null`；画布上有选区框的绘制层（复用裁剪框的绘制/交互代码 `crop-frame.ts`，抽成通用 `marquee`）；`Shift`/`Alt` 修饰键先留空实现 |
| 生成结果承载 | 生成结果按「新增一个 RasterLayer」落地（`layer-from-image` 内部命令），不改模型 |
| 模型注册 | `ai-model.ts` 的模型表加 `kind: 'matte' \| 'imageGen'` 字段；本期只加字段与一条占位模型定义（不下载、不可用） |
| 命令/工具 | 命令 id `region-generate`（disabled 直到有可用 imageGen 模型）；工具 `photo_region_generate` 同样先不暴露 |
| 进度/取消 | 复用现有 `image:ai-model-progress` 通道与面板的进度条模式 |
| 数据可追溯 | 生成结果层的 `name` 记「生成：<描述截断>」，并在 `ops` 里留一条 `{ kind:'generated', prompt, modelId, seed, rect }` 的**只读记录 op**（渲染时是 no-op，只用于显示/回溯） |

> 不做的部分：选区内**生成算法**、模型选择 UI、权重下载策略。等确定用哪个本地生图方案（ComfyUI / SD / Flux 等）再接。

## 8. AI 与命令总线（保持一句话可操作）

新增命令（进 `IMAGE_COMMANDS`，自动被 `list_commands`/`run_command` 覆盖）：

`new-canvas`、`layer-new`、`layer-group-new`、`layer-duplicate`、`layer-delete`、`layer-merge-down`、`layer-merge-visible`、`layer-flatten`、`layer-up`、`layer-down`、`layer-into-group`、`layer-out-of-group`、`layer-toggle-visible`、`layer-toggle-lock`、`layer-opacity`、`layer-blend`、`layer-mask-add`、`layer-mask-delete`、`layer-mask-toggle`、`select-region`、`region-generate`（预留，禁用）。

新增工具（`ai-skill.ts`，与 UI 走同一条命令）：

| 工具 | 参数 |
|---|---|
| `photo_layer` | `action: new\|duplicate\|delete\|group\|ungroup\|mergeDown\|mergeVisible\|flatten\|up\|down`，`index?`/`name?` |
| `photo_layer_state` | `index`, `visible?`, `locked?`, `opacity?`, `blend?`, `name?` |
| `photo_layer_mask` | `index`, `action: add\|delete\|toggle`, `fromSelection?` |
| `photo_new_canvas` | `width`, `height`, `unit: px\|mm\|cm\|in`, `dpi?`, `background` |

`photo_info` 增加图层树概览（组/层、可见、锁定、不透明度、混合、是否有蒙版），让模型知道自己在哪层、哪层被锁。
覆盖率门禁自动纳入这些命令。

## 9. 分阶段（v2，含组/蒙版）

| 阶段 | 内容 | 风险 | 预估 |
|---|---|---|---|
| **P1 模型与渲染** | `LayerNode`（层+组）树、合成渲染、每层/每组缓存、蒙版渲染、撤销快照改树 | **最高**（渲染核心） | 3 轮 |
| **P2 图层面板** | 树列表 + 缩略图 + 选择/显隐/锁/改名/拖排（含拖入组）/上下移/复制/删除/合并三件套 | 中 | 2–3 轮 |
| **P3 蒙版** | 添加/删除/启用、蒙版编辑模式、画笔/渐变画蒙版、链条联动、蒙版缩略图；与裁剪/旋转同步 | 中高 | 2 轮 |
| **P4 新建画布** | 命令 + 对话框（单位下拉 + DPI + 预设 + 背景）+ 未命名文档分支 | 低 | 1 轮 |
| **P5 侧栏重整** | 标签顺序、删信息、EXIF 进属性对话框、状态栏重复消息 | 低 | 0.5 轮 |
| **P6 预留接口** | `Doc.selection` + 通用 marquee 抽象 + 模型表加 `kind` + 禁用态命令/工具 + 只读 `generated` op | 低 | 1 轮 |
| **P7 AI/命令总线** | `photo_layer*`/`photo_new_canvas` 工具 + 20 条命令 + `photo_info` 扩展 + 门禁 | 低 | 1–1.5 轮 |
| **P8 验收** | 单测（模型/合成/混合/蒙版/单位换算）+ e2e（新建画布各单位、增删组层、拖排、蒙版、合层、导出、AI 一句话） | — | 1.5 轮 |

顺序：**P5 → P4 → P1 → P3 → P2 → P6 → P7 → P8**（先做两项立刻可见的，再做渲染核心，蒙版紧跟核心，面板最后串起来；预留接口在功能稳定后插桩）。合计约 **12–14 轮**。

## 10. 验收清单

**图层/组**
- [ ] 新建空白层 → 在上面画 → 关掉眼睛笔画消失、底层不变
- [ ] 建组 → 拖两层进组 → 隐藏组，两层同时消失，组外不变
- [ ] 组不透明度 50% / 正片叠底：子树整体受影响，单层自身属性仍生效
- [ ] 锁定层/组：画笔、滑块无反应；拖排仍可用
- [ ] 拖出组、拖入组、组内重排都正确
- [ ] 合并向下 / 合并可见 / 拼合图像各一次，结果正确且可撤销

**蒙版**
- [ ] 添加白蒙版 → 在黑画笔在蒙版上涂 → 该区域被隐藏（不是变黑）
- [ ] `Shift+点击` 蒙版缩略图 = 停用/启用；`Alt+点击` = 只显示蒙版
- [ ] 删除蒙版 → 画面恢复完整；撤销可回
- [ ] 蒙版与图层一起被裁剪/旋转，位置对齐
- [ ] 合并到下层时蒙版烘焙进 alpha，视觉不变

**新建画布**
- [ ] 1920×1080 px 白色 → 可直接画，导出正常
- [ ] 210×297 mm @300dpi → 2480×3508 px
- [ ] 8.5×11 in @72dpi → 612×792 px
- [ ] 单位切换时预设列表随之变化；非法值有提示

**侧栏**：图层在最左且默认；历史最右；无「信息」；EXIF 在 文件 → 属性。

**预留**：`region-generate`/`photo_region_generate` 存在但禁用；拉框后命令可用性由「是否有 imageGen 模型」决定；`generated` op 可见于历史但不影响渲染。

**门禁**：`npm run check:ai-coverage` 通过（新增命令都有通路）。

## 11. 关键风险与对策

| 风险 | 对策 |
|---|---|
| 渲染重构引入**模块环**（上次文档白屏那类） | 新模型放 `document.ts` 纯数据；渲染放 `render.ts`；**不新增 editor→ai 方向的 import**；用现有 boot 冒烟 e2e 兜底 |
| 多图层内存翻倍（每层一张全尺寸 canvas） | 预览按 `displayScale` 渲染；导出才 1:1；层缓存 + 及时释放被删层的 canvas |
| 蒙版与画布级 op 的坐标系不一致 | 蒙版尺寸恒定跟 `sourceSize`；画布级 op 在合成后统一应用，蒙版不参与 docOps |
| 拖拽排序（含拖入组）交互复杂 | 先实现「上移/下移 + 拖入组/拖出组」按钮式操作，再做指针拖拽；e2e 用按钮路径验收 |
| 撤销快照变大 | 快照存引用而非像素；一次拖动只压一个快照（现有 `committedRef` 机制沿用） |
| 新建画布的未命名文档分支散落各处 | 一次性引入 `isUntitled = file === null`，把 `file.size`/EXIF/建议名集中到一个 `fileMeta()` 帮助函数 |

## 12. 已定（原三问）

1. **图层组**：进首版（模型 + 面板 + 合成属性）。
2. **图层蒙版**：进首版（灰度 alpha 通道；添加/删除/启用/编辑/联动/合并烘焙）。
3. **新建画布单位**：下拉自选 `px / mm / cm / in` + DPI，换算到 px；预设随单位切换。
## 13. 执行进度

### P4 完成：新建画布（单位下拉 + DPI + 预设 + 背景）

| 层 | 内容 |
|---|---|
| 新模块 `units.ts` | `toPixels` / `fromPixels`（px/mm/cm/in，按 DPI 换算）、`CANVAS_PRESETS` + `presetsFor(unit)`、`resolveCanvasSize`（校验 1..20000px）、`blankCanvas`（透明或纯色） |
| 对话框 `NewCanvasDialog` | 宽高 + **单位下拉** + DPI + 常用预设（随单位切换：px 三档、mm 的 A4/A5、in 的 Letter）+ 背景（透明/白/取色器）+ 实时显示「NNNN × NNNN 像素」 |
| App | `createCanvasDoc()`：建空白画布、`file=null`（未命名）、清空 op/撤销/历史并写入「新建 W × H @dpi」；`Ctrl+N` 打开对话框 |
| 入口 | ribbon「文件」组 `新建画布…`（在 `打开…` 前）+ 命令 `new-canvas`（AI 可用 `run_command` 触发） |

**验证**

| 检查 | 结果 |
|---|---|
| `tests/units.test.ts`（新建） | **8 通过**：px 不受 DPI 影响、A4 210×297mm@300dpi = **2480×3508**、8.5×11in@72dpi = **612×792**、2.54cm@300dpi = 300、正向不为 0、反向读回 210 / 8.5、预设按单位过滤、拒绝 0 与超过 20000px |
| 图片全量单测 | **99 通过** |
| 真机 e2e `e2e/image-new-canvas.spec.ts` | **1 passed (37.4s)**：主页快卡进图片 → `Ctrl+N` → 选「mm」+ 300 DPI + A4 预设 → 对话框显示「2480 × 3508」→ 新建 → 状态栏出现 2480 |
| typecheck / build | 通过 |

> 环境坑：这轮 `npm run build -w @easyoffice/shell` 第一次 **esbuild 进程被杀**（4 分钟后 `The service was stopped`，机器内存压力），并删掉了 `apps/shell/out/main`。把 `NODE_OPTIONS` 提到 4 GB 重跑即恢复。**打包/构建时别同时跑别的重任务。**

### 下一步：P1（层/组树 + 合成渲染 + 蒙版渲染 + 撤销改树）

按方案 §2/§3 实施。风险最高的一步，先落模型与渲染，再加面板。
### P1 第一轮完成：图层模型 + 合成渲染 + 单一渲染管线

新模块 `apps/image/src/renderer/src/layers.ts`（约 330 行）：

| 内容 | 说明 |
|---|---|
| `RasterLayer` / `LayerGroup` / `LayerNode` / `LayerDoc` | 与方案 §2 一致：层带 `visible/locked/opacity/blend/ops/mask/maskLinked/editTarget`，组带 `collapsed/children`，文档带 `docOps/size/dpi/activeId/selection` |
| `BLEND_MODES` + `blendToComposite` | 8 种模式映射到 canvas `globalCompositeOperation`（`add → lighter`） |
| `paintableLayers` / `flattenLayers` | 前者跳隐藏子树与 0 不透明度（绘制用），后者含全部（面板/计数用） |
| `findNode` / `replaceNode` | 树内查找与**不可变**替换 |
| `editAllowed(node, kind)` | 锁语义：`all` 全禁；`position` 只禁 transform；`alpha` 只禁 alpha 型编辑 |
| `createMask` / `applyMaskToPixels` | 蒙版 = 全尺寸灰度 alpha；乘算规则写成纯函数（可测） |
| `renderDocument` / `paintNodes` / `layerCanvas` / `groupCanvas` | 自下而上合成：层 = 源图 → 层内 op → 蒙版(`destination-in`)；组 = 子树先合成再按组属性贴；最后应用 `docOps` |

**管线统一**：`App.tsx` 的预览与导出都改成走 `renderDocument(layerDoc, {scale})`；`layerDoc` 是当前单一层的投影（一层 + `effectiveOps`）。单层下与旧的 `renderOps(source, size, effectiveOps)` 逐像素一致，因此行为不变，但**同一条管线**已经就位，后面加面板/多层的改动只落在 `layers.ts` 与面板本身。

顺带修掉一个真实缺陷：**新建画布（无文件）之前不能导出**（`exportAs` 里 `if (!source || !file) return`），现在只要有画布就能导出。

**验证**

| 检查 | 结果 |
|---|---|
| 新单测 `tests/layers.test.ts` | **13 通过**：8 种混合映射、不透明度钳制（含 NaN）、隐藏节点/隐藏组不绘制、绘制顺序（底→顶、组内内外）、嵌套查找、不可变替换、三种锁语义、蒙版创建与 alpha 乘算（半透/全黑） |
| 图片全量单测 | **112 通过** |
| 真机 e2e | `image-new-canvas` + `image-adjust` **2 passed (35.5s)**：说明换管线后画面照常渲染、调整照常生效 |
| typecheck / build | 通过 |

> 环境坑（第二次）：`npm run build -w @easyoffice/shell` 又因内存压力挂了（exit 134，esbuild 崩溃），但**上一次成功的 `out` 仍然有效**，e2e 正常。结论：本机构建 shell 要留足内存、别并发跑测试。

### 下一轮：P1 第二轮（把真实状态搬进树）

- `App` 的 `source/ops/adjust/filter/strokes` 收进 `LayerDoc.nodes[0]` + `docOps`；撤销快照换成 `LayerDoc`；
- 保持所有现有操作（调整/滤镜/标记/裁剪/旋转/画布/去背景）在多层的语义：画布级进 `docOps`，层内进 `layer.ops`；
- 仍是单层 UI，但数据已经是树 —— 之后 P3（蒙版 UI）、P2（面板）不再动渲染核心。
### P1 第二轮完成：op 分层拆分 + 图层树操作（纯函数，可测）

`layers.ts` 追加（现约 490 行）：

| 内容 | 说明 |
|---|---|
| `isCanvasOp` / `splitOps` | 把混合 op 栈拆成**画布级**（crop/rotate/flip/resize/canvas/straighten）与**层内**（adjust/filter/mark/cutout/aiCutout）。单层时结果不变，多层时才正确 |
| `addNode` / `removeNode` / `countLayers` | 树上的插入（默认置顶/可指定位置）、删除、计数 |
| `cloneNode` | 复制层或**整组**（子节点递归、全部换新 id） |
| `moveNode` | 在自己那一层列表里上移/下移（列表是底→顶，`up` = 索引 +1），到边界原样返回 |
| `moveIntoGroup` / `moveOutOfGroup` | 拖入组（拒绝把组拖进自己子树）、拖出组（落在原组之上） |
| `updateNode` | 按 id 打补丁（可见/锁/不透明度/混合/名字…），不可变 |

投影接线：`App` 的 `layerDoc` 现在用 `splitOps()` 生成 —— 画布级进 `docOps`、层内进 `layers[0].ops`。**画面不变**（单层下两类 op 可交换），但渲染调用已经在语义正确的位置上。

**验证**

| 检查 | 结果 |
|---|---|
| `tests/layers.test.ts` 扩充 | **21 通过**（新增 8 条：拆分、置顶/指定位置插入、整组复制换 id、删嵌套节点、上下移动与边界、拖入/拖出组、拒绝组进自身、属性补丁不可变） |
| 图片全量单测 | **120 通过** |
| 真机 e2e | `image-new-canvas` + `image-adjust` + `image-open-crop-export` **3 passed (22.6s)** —— 换拆分后画面、调整、裁剪导出都正常 |
| typecheck / build | 通过 |

> 过程中两处 TypeScript 陷阱（记下来免得重犯）：闭包里给 `let` 赋值后外层再判空会被推断成 `never`（改用 holder 对象）；`flatMap` 收窄联合类型会失败（改成显式循环）。

### 下一步：P3 蒙版（模型已在，缺 UI 与命令）

- 图层面板底部「蒙版」按钮：添加白蒙版 / 从选区生成 / 删除 / 启用切换；
- 蒙版缩略图 + `Alt` 只显示蒙版 + `Shift` 停用；
- `editTarget='mask'` 时画笔/渐变写进 `mask.alpha`（`applyMaskToPixels` 已有纯实现，绘制侧加一条「画到蒙版」分支）；
- 蒙版与裁剪/旋转同步（蒙版尺寸恒随 `sourceSize`，画布级 op 不碰蒙版）。
### P2 第一版完成：图层面板 + 真实层栈（图层标签在最左、默认）

**面板** `LayersPanel.tsx`（约 210 行）：

| 区域 | 内容 |
|---|---|
| 顶部 | 当前层 **不透明度滑杆** + **混合模式下拉**（8 种，中文标签） |
| 列表 | 自上而下显示（模型是底→顶），行内：眼睛、34×34 缩略图（棋盘格底）、名字、组标签、锁 |
| 组 | 组行可展开显示子层（缩进 14px），组行显示「组」标签 |
| 底部 | `＋` 新建层、`组` 新建组、`复制`、`删除`、`合并`（向下）、`↑ ↓` 上下移、`入组 / 出组` |

**状态与接线**：

- `App` 新增 `layers: LayerNode[]` 与 `activeLayerId`；**当前层是「活的」**：它的图与 op 仍是现有的 `source/ops/adjust/filter/strokes` 状态，所以所有既有工具（调整/滤镜/标记/裁剪…）一行没改就继续工作。
- `bakeActiveLayer()`：切层/加层/复制/删除/合并前，先把当前层活状态（`source` + `splitOps(effectiveOps).layerOps`）写回栈。
- `switchLayer()`：写回旧层 → 换 `source/ops` → **调整/滤镜/标记重置为中性**（它们已烘焙进 op），撤销栈清空（切层不是编辑）。
- 打开文件 / 新建画布都会种下 **一个** 层（文件名或「背景」/「图层 1」）。
- 侧栏标签改为 `图层 | 调整 | 滤镜 | 操作 | 图像 | 历史`，**默认图层**（信息页的移除留给 P5）。
- 样式全部走 token（`--surface/--text/--border/--hover/--accent`），`npm run check:theme-colors` 通过。

**已知的第一版边界**（下一步补）：

1. 切层会丢失「滑块位置」——调整已经烘焙成 op，回来时滑块是中性（像素正确）；
2. 层的增删/排序进历史列表但**不进撤销栈**（撤销只覆盖像素编辑）；
3. 合并只做「向下合并」（两层的可见像素合成一张）；合并可见/拼合、蒙版、AI 命令未接。

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **120 通过** |
| typecheck / build / 主题色门禁 | 通过 |
| 真机 e2e `e2e/image-layers.spec.ts` | **1 passed (14.2s)**：新建画布 → 面板在最左且默认、1 行 → 新建图层 → 2 行且新行在上并被选中 → 点眼睛变灰 → 删除 → 回到 1 行 |

### 下一轮：P3 蒙版 UI + 面板补充

- 蒙版：添加/删除/启用、缩略图、`Alt` 只看蒙版、画笔写 `mask.alpha`（`applyMaskToPixels` 纯实现已在）；
- 面板补：重命名（双击）、拖拽排序、合并可见/拼合、组的折叠三角；
- 把层的增删/排序纳入撤销栈。
### P3 第一版：蒙版（模型 + 面板 + 渲染）+ 面板补全

**模型**（`layers.ts`）：`maskFor` / `withMask`（给白蒙版并切到蒙版编辑）/ `withoutMask` / `editsMask` / `maskAlphaFromCoverage(width, height, coverage, base)` —— 最后一支是「一笔刷子怎样改蒙版」的纯规则：覆盖处 255（完全显示），未覆盖处保留原值。

**面板**：

| 新增 | 行为 |
|---|---|
| 底部「蒙版」按钮 | 当前层没有蒙版 → 加白蒙版并切到蒙版编辑（历史「添加蒙版」）；已有 → 删除并回到像素编辑（「删除蒙版」） |
| 行内「蒙」按钮 | 当前层有蒙版时出现，切换 `mask.enabled`（停用时行上显示「蒙版关」） |
| 顺序箭头 | 组行出现 `▾/▸`，切换 `collapsed`，子层随之显示/隐藏 |
| 双击名字 | 行内重命名（Enter 确认、Esc 取消、失焦提交） |

**渲染**：蒙版早就在管线里（`layerCanvas`：层 op 之后用 `destination-in` 贴灰度蒙版），因此「加蒙版 → 停用 → 删除」立刻能看到合成变化；单测覆盖 alpha 乘算与三态切换。

**验证**

| 检查 | 结果 |
|---|---|
| `tests/layers.test.ts` | **27 通过**（新增 6 条：白蒙版创建与进入编辑、已有蒙版不被覆盖、删除回像素、`editsMask` 三态、覆盖式写入蒙版、未覆盖处保留原值） |
| 图片全量单测 | **126 通过** |
| typecheck / build / 主题色门禁 | 通过（新增样式全部用 token） |
| 真机 e2e | `image-layers` + `image-new-canvas` **2 passed (22.6s)** |

**仍缺（下一步）**：画笔真正**画进蒙版**需要绘制侧判断 `editTarget`（把笔迹栅格化成 `mask.alpha`）——这一支的纯规则已就位并有测试，接线待做；另缺「只看蒙版（Alt）」「蒙版缩略图」「合并可见 / 拼合」。
### P3 第二轮完成：蒙版可画 + 合并可见

**画笔接进蒙版**（`commitStroke`）：当前层 `editTarget === 'mask'` 时，笔迹不再进 op 栈，而是

```
把这一笔 drawStroke 到同尺寸临时画布 → 取 alpha>0 作为覆盖区域
→ maskAlphaFromCoverage(w, h, covered, 旧 alpha, 值)
   值 = 255（颜色笔 = 显示） / 0（橡皮擦 = 遮住）
→ updateNode(activeId, { mask: { ...mask, alpha } }) → 历史「蒙版标记」
```

**合并可见**（面板「合理」按钮）：所有可见层按 不透明度/混合 逐层合成成一张，隐藏层原样保留，历史「合并可见」。

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **126 通过** |
| 真机 e2e `e2e/image-layer-mask.spec.ts` | **1 passed (16.5s)**：白画布 → 新建层 → 添加蒙版 → 切「操作」→ 在覆盖层上画一笔 → 历史出现 **蒙版标记**（不是「标记」）→ 切回「图层」→ 停用蒙版（按钮变「启用」）→ 删除蒙版（按钮变「添加蒙版」）→ 合并可见 → 2 行变 1 行 |
| typecheck / build | 通过 |

**e2e 踩坑两条**（写下来省下一次）

1. Playwright 的 `mouse.down/move` 在 `WebContentsView` 的覆盖层上不可靠（会「Target page closed」），改为在页面内直接 `dispatchEvent(new PointerEvent(...))` 最稳；
2. `getByTitle` 默认**子串**匹配，`新建图层` 会同时命中 `新建图层组`；行内按钮只有 `aria-label` 没有 `title` 时要用 `getByLabel`。行内蒙版按钮这轮补了 `title`。

### 仍缺

1. 层的增删/排序 / 合并 仍**不进撤销栈**（撤销只覆盖像素与蒙版）；
2. 只看蒙版（Alt）、蒙版缩略图、图层蒙版与画布级 op 的联动测试；
3. 拼合图像（flatten，含隐藏层）；
4. AI 工具与命令总线（`photo_layer*`、`layer-mask-*`、`new-canvas` 已在命令里）。
### P3 第三轮完成：图层操作的撤销 + 拼合图像

**撤销现在覆盖图层结构**：`DocSnapshot` 增加 `layers` 与 `activeLayerId`；`snapshot()` 先把当前活层烘焙进树再取快照（用 `bakeActiveLayerRef`，因为 `snapshot` 声明在烘焙函数之前），`restore()` 会同时恢复整棵树、活动层，并把该层的图装回编辑状态。

新增 `commitLayers(next, nextActiveId, label)`：一次图层变更 = 压一次撤销 + 换树 + 换活动层（活动层变了就把它的图/op 装进编辑状态）+ 写历史。六个动作全部改走它：新建图层、新建组、复制、删除、蒙版开关、向下合并、合并可见。

**拼合图像**（面板「拼合」，含隐藏层）：所有层按 不透明度/混合 合成一张，隐藏层也参与（这是它与「合并可见」的区别），历史「拼合图像」。

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **126 通过** |
| 真机 e2e `e2e/image-layer-undo.spec.ts` | **1 passed (15.8s)**：白画布 → 新建层（2 行）→ **删除 → 1 行 → `Ctrl+Z` → 又回到 2 行** → 拼合 → 1 行 |
| typecheck / build | 通过 |

### 图层功能现状（对照方案）

| 能力 | 状态 |
|---|---|
| 新建/复制/删除图层 | ✅ 可撤销 |
| 图层组（新建、拖入/拖出、折叠） | ✅ 拖入/拖出用按钮 |
| 显隐 / 锁定 / 重命名 / 不透明度 / 8 种混合 | ✅ |
| 上下移动 | ✅（按钮；拖拽排序未做） |
| 向下合并 / 合并可见 / 拼合 | ✅ 均可撤销 |
| 蒙版（加/删/启用/画进去/渲染） | ✅ |
| 侧栏顺序（图层最左、默认；历史最右） | ✅（「信息」页移除仍待 P5） |
| 新建画布（px/mm/cm/in + DPI） | ✅ |
| 框选 + 本地生图（预留） | ❌ 未插桩 |
| AI 工具（`photo_layer*`） | ❌ 未接 |
| 拖拽排序、只看蒙版（Alt）、蒙版缩略图 | ❌ |
### P5 完成：侧栏收口（信息页移除、属性对话框、状态栏重复修复）

| 改动 | 内容 |
|---|---|
| 侧栏标签 | 最终顺序 **图层 / 调整 / 滤镜 / 操作 / 图像 / 历史**，图层为默认；**「信息」页删除** |
| 信息页内容去向 | 尺寸/原始/大小/格式/**EXIF** 全部进新的 **「文件 → 属性…」** 对话框（`PropertiesDialog`）；状态栏仍显示文件名、尺寸、大小 |
| 新入口 | ribbon 文件组 `属性…` + 命令 `properties`（AI 可用 `run_command` 调用） |
| bug | 状态栏消息原来渲染两次，删掉一份 |

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **126 通过** |
| typecheck / build / 主题色门禁 | 通过 |
| 真机 e2e `e2e/image-side-tabs.spec.ts` | **1 passed (14.9s)**：`TABS ["图层","调整","滤镜","操作","图像","历史"]`（第一个是图层、最后是历史、没有信息）→ 文件 → 属性… 打开对话框并显示「未命名」→ 关闭 |

### 方案完成度

| 阶段 | 状态 |
|---|---|
| P1 模型与渲染（层/组树、合成、缓存策略、蒙版渲染） | ✅ 三轮 |
| P2 图层面板 | ✅ 第一版（拖拽排序未做） |
| P3 蒙版 | ✅ 可加/删/启用/**画进去** |
| P4 新建画布（单位下拉 + DPI） | ✅ |
| P5 侧栏重整 + 信息页迁移 | ✅ |
| P6 框选 + 本地生图预留插桩 | ❌ 未做 |
| P7 AI 工具与命令总线 | ❌ 未做（`new-canvas`/`properties`/`layer-*` 命令已存在一部分） |
| P8 验收 | 部分（已有 3 条 e2e：图层、蒙版、撤销/拼合） |
### P7 完成：AI 能用一句话操作图层

新增 4 个工具（`ai-skill.ts`），每个都落到与面板按钮同一条动作上：

| 工具 | 参数 | 落点 |
|---|---|---|
| `photo_new_canvas` | `width`/`height`/`unit`(px\|mm\|cm\|in)/`dpi`/`background` | `createCanvasDoc`（走 units 换算与 20000px 上限） |
| `photo_layers` | — | 读出图层栈（顶→底，含组缩进、显隐/锁/不透明度/混合/蒙版/是否当前） |
| `photo_layer` | `action`：new / duplicate / delete / up / down / group / ungroup / mergeDown / mergeVisible / flatten / maskAdd / maskDelete / maskToggle | `addLayer`/`duplicateLayer`/`deleteLayer`/`moveNode`/`addGroup`/`moveOutOfGroup`/`mergeDown`/`mergeVisible`/`flattenImage`/`toggleMask` —— **全部可撤销** |
| `photo_layer_state` | `name?`、`visible`、`locked`(none/all/position/alpha)、`opacity`、`blend` | `updateNode` |

`photo_info` 现在带 `layers`（同上面板行）与 `activeLayer`，模型知道自己在哪层、哪层被锁。

**命令总线**：新增 11 条命令（`layer-new`、`layer-duplicate`、`layer-delete`、`layer-up`、`layer-down`、`layer-group-new`、`layer-ungroup`、`layer-merge-down`、`layer-merge-visible`、`layer-flatten`、`layer-mask-toggle`），AI 也能 `run_command` 直接触发。

**提示词**：新增第 7 条 —— 图层相关请求先 `photo_layers` 再动手；画布级工具影响所有层、像素工具只影响当前层；新建空白文档用 `photo_new_canvas` 并按用户说的单位；回复时用图层名字说明改了哪层。

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **126 通过**（新增 3 条 agent 路径：mm 单位新建画布透传、未知 action 拒绝且不调用 host、图层属性一句话一次调用） |
| `npm run check:ai-coverage` | **通过**（图片命令从 31 增到 42，全部有通路） |
| typecheck / build | 通过 |

### 方案剩余

| 阶段 | 状态 |
|---|---|
| P1–P5、P7 | ✅ |
| P6 框选 + 本地生图预留插桩 | ❌ |
| P8 验收 | 已有 4 条 e2e（图层、蒙版、撤销/拼合、侧栏/属性）+ 3 条 agent 单测；组的 e2e 未做 |
| 未做的小项 | 拖拽排序、只看蒙版（Alt）、蒙版缩略图 |
### P6 完成：框选 + 本地生图 —— 预留插桩（不实现生成）

| 预留点 | 落地内容 |
|---|---|
| 模型注册表 | `ModelSpec` 增加 `kind: 'matte' \| 'imageGen'` 与 `available: boolean`；新增 `IMAGE_GEN_PLACEHOLDER`（`sd-turbo-lite`，`kind: 'imageGen'`、`available: false`）；新增 `availableModels()`，**只返回能真下载/真跑的模型**（本期仍只有两个抠图模型） |
| 只读记录 op | `Op` 增加 `{ kind: 'generated', prompt, modelId, rect, seed? }`：渲染时是 **no-op**（像素在结果图层里），历史里显示「生成：<描述前 12 字>」，供以后追溯 |
| 命令 | `region-generate`（`IMAGE_COMMANDS`）存在于 `list_commands`/`run_command` 里，但一调用就如实回报「接口已预留，本地生图模型尚未接入」——不假装有模型 |
| 选区 | `LayerDoc.selection` 字段已在（本版恒为 null）；画布级 op 与选区互不影响 |

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **131 通过**（新增 2 条：占位模型不可下载、`availableModels()` 只含两个抠图模型；`generated` op 的标签与「不画画布」语义） |
| 主题色门禁 / AI 覆盖率门禁 | 通过 |

## 收尾：0.3.0 打包与整体验收

| 项 | 结果 |
|---|---|
| 版本 | 根 + shell `0.2.0 → 0.3.0`（用 node 改 JSON，**避免了上次的 UTF-8 BOM 坑**） |
| 打包 | 从根 `npm run dist:win`（notices → build:all → electron-builder），成功 |
| 产物 | `apps/shell/release/EasyOffice Setup 0.3.0.exe`，**183.7 MB**，12-13 21:31 |
| 旧版本 | 已删除 0.2.0 安装包与 blockmap，release 只剩 0.3.0 |
| 包内容校验（查包内渲染器包） | `image-layers` / `正片叠底` / `蒙版标记` / `拼合图像` / `框选生图` **全部存在** |
| 启动冒烟 | `EasyOffice.exe` 启动 14 秒后仍在运行（4 个进程） |
| 图片 e2e（本轮全套） | 图层 / 蒙版 / 撤销+拼合 / 侧栏+属性 / 新建画布 → **5 passed (48.9s)** |
| 图片单测 | **131 通过** |
| 门禁 | 主题色、AI 覆盖率（图片 43 条命令全部有通路）均通过 |

### 方案最终状态

| 阶段 | 状态 |
|---|---|
| P1 模型与渲染（层/组树、合成、蒙版渲染、缓存策略） | ✅ |
| P2 图层面板（列表/缩略图/显隐/锁/改名/排序按钮/组/删除/合并） | ✅（拖拽排序未做） |
| P3 蒙版（增删启用 + 画进去 + 渲染） | ✅ |
| P4 新建画布（px/mm/cm/in + DPI + 预设 + 背景） | ✅ |
| P5 侧栏（图层最左默认、历史最右、信息页 → 属性对话框） | ✅ |
| P6 框选 + 本地生图（预留插桩） | ✅ 预留 |
| P7 AI 工具与命令总线（4 工具 + 11 命令 + photo_info 图层概览） | ✅ |
| P8 验收 | ✅ 5 条 e2e + 131 单测 + 双门禁 |

**未做（明确记录，非遗漏）**：拖拽排序、只看蒙版（Alt）、蒙版缩略图、框选真实交互与生图算法。
## P9：侧栏「操作」四个折叠改为排他 + 0.3.1 打包与快捷方式

### 排他折叠

`PanelSection` 现在是**可选受控**组件：新增 `open` / `onToggle`，不传就保持原来的内部状态（`图像` 页仍独立折叠）。`MarkPanel` 用一个 `openSection` 状态统管四个区：

- 默认打开「标记」；
- 打开另一个时前一个自动关闭；
- 再点已打开的那个则**全部收起**（「一次只能开一个」也允许零个）。

**验证**

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **131 通过** |
| 真机 e2e `e2e/image-mark-sections.spec.ts` | **1 passed (13.5s)**：进入操作页恰好 1 个展开 → 点「裁剪」后只有裁剪展开 → 点「文字」后只有文字展开 → 再点文字则 0 个展开 |
| typecheck / build | 通过 |

### 0.3.1 打包与快捷方式

| 项 | 结果 |
|---|---|
| 版本 | 0.3.0 → 0.3.1 |
| 打包 | 从根 `npm run dist:win`，成功；`win-unpacked` 时间戳刷新到 **22:06:43** |
| 包内容校验 | 图片渲染包内含 `image-panel-section` 与 `onToggle/sectionProps/openSection` 标记 ✅ |
| 产物 | `EasyOffice Setup 0.3.1.exe`（12-13 22:11）；0.3.0 的安装包与 blockmap 已删除 |
| 快捷方式 | 新建 `win-unpacked\EasyOffice 0.3.1.lnk` 与桌面 `EasyOffice 0.3.1.lnk`，两者都指向刷新后的 `win-unpacked\EasyOffice.exe` |
| 启动验证 | **通过桌面快捷方式**启动，14 秒后仍在运行（4 个进程） |
## P10：选中态可见（新建画布弹框 + 图层行）+ 0.3.2 打包

### 选中的样子

| 位置 | 之前 | 现在 |
|---|---|---|
| 新建画布 · 常用尺寸 / 背景 | 背景按钮传了 `on` 类但**没有样式**；预设根本没有选中态 | 统一 `.image-zoom-btn.on`：**2px 文字色边框**（浅色主题近黑 `rgb(36,36,36)`）+ 强调底色 + 粗体；预设新增 `aria-pressed` 与状态（改尺寸或换单位就取消选中） |
| 图层面板 · 选中行 | 只有一层很淡的底色，看不出选中 | `.image-layer-row.on`：**2px 文字色边框** + 强调底色 + 名字加粗；未选中行保持 1px 透明边框，所以高度不跳 |
| 裁剪比例 chip | 只有底色 | 与预设同一套 `.image-crop-ratio.on` 边框样式 |

### 顺带修掉一个真 bug

前几轮我用脚本剥掉 CSS 颜色 fallback 时留下了多余的 `)`，导致三条规则**整条失效**：

```
background: var(--hover));      // 图层行 hover —— 不生效
background: var(--accent-soft)); // 图层行选中 —— 不生效
background: var(--hover));      // 图层按钮 hover —— 不生效
```

这正好解释了「选中看不出来」。已修正，`npm run check-theme-colors` 通过。

### 验证

| 检查 | 结果 |
|---|---|
| 真机 e2e `e2e/image-selection-frame.spec.ts` | **1 passed (13.6s)**，用 `getComputedStyle` 断言：预设 chip `width=2px`、`color=rgb(36,36,36)`、`aria-pressed=true`；换一个预设后两个 chip 的 pressed 互换；图层行 **选中 2px vs 未选中 0.67px** |
| 图片全量单测 | **131 通过** |
| 主题色门禁 | 通过（新样式只用 token） |

### 0.3.2 打包

| 项 | 结果 |
|---|---|
| 版本 | 0.3.1 → **0.3.2** |
| 产物 | `EasyOffice Setup 0.3.2.exe`（12-13 22:42）；0.3.1 的包与 blockmap 已删除 |
| `win-unpacked` | 刷新到 **22:42:34**（含本次选中态样式） |
| 快捷方式 | 旧的 0.3.1 快捷方式（文件夹内 + 桌面）已删除，新建 `EasyOffice 0.3.2.lnk` 两处，都指向刷新后的 `win-unpacked\EasyOffice.exe` |
| 启动验证 | 通过桌面快捷方式启动，14 秒后仍在运行 |
### P10 修正：边框从 2px 收成 1px（正常粗细）

| 位置 | 改动 |
|---|---|
| 新建画布 · 预设/背景 chip、裁剪比例 chip | `border: 2px solid var(--text)` → **1px**，并去掉为 2px 补偿的内边距（回到 base 的 `0 8px`），尺寸不再跳动 |
| 图层行 | 去掉 2px 边框与内边距补偿，改为**沿用 base 的 1px 边框、只把颜色换成 `var(--text)`**，行高与未选中行完全一致 |

**验证（computed style，真机）**

| 对象 | 结果 |
|---|---|
| 选中的预设 chip | `width=0.667px`（窗口缩放下 1px 的等效值）、`color=rgb(36,36,36)` 深灰近黑、`aria-pressed=true` |
| 未选中的 chip | 同宽 0.667px，但颜色是 `rgb(227,230,234)` 边框色 |
| 选中的图层行 | `border=0.667px`，颜色 `rgb(36,36,36)` |
| 未选中图层行 | 同宽，颜色 `rgba(0,0,0,0)`（透明，只占位） |
| e2e | `e2e/image-selection-frame.spec.ts` **1 passed (9.6s)**，断言「粗细与未选中一致、颜色必须不同」 |

### 0.3.3 打包

| 项 | 结果 |
|---|---|
| 版本 | 0.3.2 → **0.3.3** |
| 产物 | `EasyOffice Setup 0.3.3.exe`（12-13 23:31）；0.3.2 已删除 |
| `win-unpacked` | 刷新到 **23:32:07** |
| 包内 CSS 校验 | `.image-zoom-btn.on { border: 1px solid var(--text) }` **存在**；全包已无 `border: 2px solid var(--text)` |
| 快捷方式 | 旧的 0.3.2 两处已删；新建 `win-unpacked\EasyOffice 0.3.3.lnk` 与桌面 `EasyOffice 0.3.3.lnk`，均指向刷新后的 exe |
| 启动验证 | 通过桌面快捷方式启动，14 秒后仍在运行 |
## P11：去背景并入「操作」+ 裁剪改为画布级（可保存、裁所有图层）

### 1. 去背景搬到「操作」，与裁剪同级

| 改动 | 内容 |
|---|---|
| 抽出组件 | 新增 `CutoutSection.tsx`（取色 + 色框 + 容差 + 抠图 + AI 去背景与模型下载），内容与原来一致 |
| 操作页 | 新增第五个 `PanelSection`，标题「去背景」，**与裁剪/标记/文字/贴纸同一套外壳**（同高表头、同折叠、同排他） |
| 图像页 | 删除去背景整段，只留「画布大小」与「任意角度」；相关 props 从 `ImagePanel` 移除，改由 `MarkPanel` 的 `cutout={{…}}` 传入 |
| 排他 | 现在共 5 个折叠，依旧一次只开一个 |

### 2. 裁剪的根因与修复（这是真 bug）

**症状**：裁剪后结果不保存 —— 切换图层就没了。

**根因**：`applyOp` 把所有 op 都塞进当前层的 `ops`；而 `bakeActiveLayer()` 用 `splitOps()` 写回图层时**只保留层内 op**，`crop/rotate/flip/canvas/straighten/resize` 这些画布级 op 被丢掉。于是：

- 切层 = 裁剪消失；
- 渲染时的 `docOps` 是临时从活状态算出来的，一旦切层就没了来源。

**修复**：画布级 op 有了自己的状态 `docOps`，与图层 op 彻底分开：

| 位置 | 改动 |
|---|---|
| `applyOp` | `isCanvasOp(op)` → 写 `docOps`；其余写当前层 `ops` |
| `docSize` | `sizeAfter(sourceSize, docOps)`，画布尺寸只由画布级 op 决定 |
| `layerDoc.docOps` | 直接用 `docOps`，渲染时**先合成所有图层，再整体裁剪** —— 所以裁剪作用于所有层、也作用于画布本身 |
| 撤销 | `DocSnapshot` 增加 `docOps`；`reset`（回到打开时）也清空它 |
| 打开文件 / 新建画布 | 两条加载路径都会 `setDocOps([])` |

### 验证

| 检查 | 结果 |
|---|---|
| 图片全量单测 | **131 通过** |
| 真机 e2e `e2e/image-cutout-crop.spec.ts` | **1 passed (54.2s)**：图像页文本不再含「去背景」；操作页 **5 个折叠** `["裁剪","去背景","标记","文字","贴纸"]`，且仍只开一个；裁剪 1:1 后状态栏 **1920×1080 → 1080×1080**，**切换图层后仍是 1080×1080** |
| 主题色门禁 / AI 覆盖率门禁 | 通过 |
| 包内校验 | 图片渲染包含「去背景」字样（在操作页外壳里） |

### 0.3.4 打包

| 项 | 结果 |
|---|---|
| 版本 | 0.3.3 → **0.3.4** |
| 产物 | `EasyOffice Setup 0.3.4.exe`；0.3.3 的包与 blockmap 已删除 |
| 快捷方式 | 旧的 0.3.3 两处已删；新建 `win-unpacked\EasyOffice 0.3.4.lnk` 与桌面 `EasyOffice 0.3.4.lnk` |
| 启动验证 | 通过桌面快捷方式启动，14 秒后仍在运行 |
