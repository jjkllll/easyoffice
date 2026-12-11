/**
 * The ribbon as data: each tab lists its groups, each group its commands.
 * Adding a control means adding an entry here, so the ribbon cannot drift from
 * the commands the app actually implements.
 */
export type IconKey =
  | 'open'
  | 'saveDown'
  | 'undo'
  | 'redo'
  | 'crop'
  | 'rotateCw'
  | 'rotateCcw'
  | 'flipH'
  | 'flipV'
  | 'resize'
  | 'actual'
  | 'fit'
  | 'zoomIn'
  | 'zoomOut'
  | 'print'
  | 'adjust'
  | 'brush'
  | 'trash'
  | 'palette'
  | 'compress'
  | 'canvas'
  | 'layers'
  | 'help'
  | 'magic'
  | 'view'
  | 'ai'

export interface RibbonItem {
  label: string
  icon: IconKey
  run?: () => void
  disabled?: boolean
  tip?: string
  /** drawn in the tinted AI style (icon on an accent badge), like the other editors */
  ai?: boolean
}

export interface RibbonGroup {
  label: string
  items: RibbonItem[]
}

export interface RibbonContext {
  hasImage: boolean
  /** open the adjustments panel (the side panel shows the sliders) */
  adjust: () => void
  /** open the filter page of the side panel */
  showFilters: () => void
  /** open the marking page of the side panel */
  showMark: () => void
  /** open the image page (canvas size, angle, cutout) */
  showImagePanel: () => void
  /** open the batch dialog (no picture needs to be open) */
  batch: () => void
  /** open the keyboard cheatsheet */
  showShortcuts: () => void
  /** open the signature pad */
  signature: () => void
  /** open / collapse the conversation panel */
  toggleAi: () => void
  /** a canned instruction for the assistant; the label says which */
  aiPreset: (kind: '美化' | '风格' | '压缩') => () => void
  undoStroke: () => void
  clearStrokes: () => void
  hasStrokes: boolean
  resetFilter: () => void
  hasFilter: boolean
  autoEnhance: () => void
  resetAdjust: () => void
  /** press-and-hold to see the picture as opened */
  compare: (on: boolean) => void
  hasAdjust: boolean
  open: () => void
  exportAs: () => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  crop: () => void
  rotate: (turns: 1 | 2 | 3) => void
  flip: (axis: 'horizontal' | 'vertical') => void
  imageSize: () => void
  actualSize: () => void
  fit: () => void
  zoomIn: () => void
  zoomOut: () => void
}

export const TABS = ['开始', '调整', '滤镜', '标记', '图像', '裁剪', '视图'] as const
export type TabName = (typeof TABS)[number]

export function ribbonGroups(tab: TabName, ctx: RibbonContext): RibbonGroup[] {
  const viewGroup: RibbonGroup = {
    label: '视图',
    items: [
      { label: '实际大小', icon: 'actual', run: ctx.actualSize, disabled: !ctx.hasImage, tip: 'Ctrl+1' },
      { label: '适应窗口', icon: 'fit', run: ctx.fit, disabled: !ctx.hasImage, tip: 'Ctrl+0' },
      { label: '放大', icon: 'zoomIn', run: ctx.zoomIn, disabled: !ctx.hasImage },
      { label: '缩小', icon: 'zoomOut', run: ctx.zoomOut, disabled: !ctx.hasImage },
      { label: '快捷键', icon: 'help', run: ctx.showShortcuts, tip: '按 ? 也可以' },
    ],
  }
  const fileGroup: RibbonGroup = {
    label: '文件',
    items: [
      { label: '打开…', icon: 'open', run: ctx.open, tip: 'Ctrl+O' },
      { label: '导出…', icon: 'saveDown', run: ctx.exportAs, disabled: !ctx.hasImage, tip: 'Ctrl+E' },
      { label: '批量…', icon: 'layers', run: ctx.batch, tip: '多张一起压缩 / 转格式' },
    ],
  }
  const editGroup: RibbonGroup = {
    label: '编辑',
    items: [
      { label: '撤销', icon: 'undo', run: ctx.undo, disabled: !ctx.canUndo, tip: 'Ctrl+Z' },
      { label: '重做', icon: 'redo', run: ctx.redo, disabled: !ctx.canRedo, tip: 'Ctrl+Shift+Z' },
    ],
  }

  const aiGroup: RibbonGroup = {
    label: 'EasyOffice AI',
    items: [
      {
        label: 'EasyOffice AI',
        icon: 'ai',
        run: ctx.toggleAi,
        ai: true,
        tip: '打开 / 收起对话面板',
      },
      { label: '一键美化', icon: 'magic', run: ctx.aiPreset('美化'), ai: true },
      { label: '换风格', icon: 'palette', run: ctx.aiPreset('风格'), ai: true },
      { label: '压缩建议', icon: 'compress', run: ctx.aiPreset('压缩'), ai: true },
    ],
  }

  switch (tab) {
    case '开始':
      return [aiGroup, fileGroup, editGroup, viewGroup]
    case '标记':
      return [
        fileGroup,
        {
          label: '标记',
          items: [
            {
              label: '标记…',
              icon: 'brush',
              run: () => ctx.showMark(),
              disabled: !ctx.hasImage,
              tip: '右侧面板选工具、颜色与粗细',
            },
            {
              label: '签名…',
              icon: 'brush',
              run: ctx.signature,
              disabled: !ctx.hasImage,
              tip: '在白板上签名后放到图上',
            },
            { label: '撤销一笔', icon: 'undo', run: ctx.undoStroke, disabled: !ctx.hasStrokes },
            { label: '清除标记', icon: 'trash', run: ctx.clearStrokes, disabled: !ctx.hasStrokes },
          ],
        },
        viewGroup,
      ]
    case '滤镜':
      return [
        fileGroup,
        {
          label: '滤镜',
          items: [
            {
              label: '滤镜…',
              icon: 'magic',
              run: () => ctx.showFilters(),
              disabled: !ctx.hasImage,
              tip: '右侧面板选择预设与强度',
            },
            { label: '取消滤镜', icon: 'undo', run: ctx.resetFilter, disabled: !ctx.hasFilter },
          ],
        },
        viewGroup,
      ]
    case '调整':
      return [
        fileGroup,
        {
          label: '自动',
          items: [
            { label: '自动增强', icon: 'magic', run: ctx.autoEnhance, disabled: !ctx.hasImage },
            { label: '重置调整', icon: 'undo', run: ctx.resetAdjust, disabled: !ctx.hasAdjust },
          ],
        },
        {
          label: '面板',
          items: [
            { label: '调整…', icon: 'adjust', run: ctx.adjust, disabled: !ctx.hasImage, tip: '右侧面板逐项微调' },
          ],
        },
        {
          label: '对比',
          items: [
            {
              label: '按住对比',
              icon: 'view',
              run: () => ctx.compare(true),
              disabled: !ctx.hasImage,
              tip: '按住看原图；也可按住 \\ 键',
            },
          ],
        },
        viewGroup,
      ]
    case '图像':
      return [
        fileGroup,
        {
          label: '旋转',
          items: [
            { label: '向左旋转', icon: 'rotateCcw', run: () => ctx.rotate(3), disabled: !ctx.hasImage },
            { label: '向右旋转', icon: 'rotateCw', run: () => ctx.rotate(1), disabled: !ctx.hasImage },
            { label: '旋转 180°', icon: 'rotateCw', run: () => ctx.rotate(2), disabled: !ctx.hasImage },
          ],
        },
        {
          label: '翻转',
          items: [
            { label: '水平翻转', icon: 'flipH', run: () => ctx.flip('horizontal'), disabled: !ctx.hasImage },
            { label: '垂直翻转', icon: 'flipV', run: () => ctx.flip('vertical'), disabled: !ctx.hasImage },
          ],
        },
        {
          label: '大小',
          items: [
            { label: '图片大小…', icon: 'resize', run: ctx.imageSize, disabled: !ctx.hasImage },
            {
              label: '画布大小…',
              icon: 'canvas',
              run: ctx.showImagePanel,
              disabled: !ctx.hasImage,
              tip: '右侧面板：画布、角度、去背景',
            },
          ],
        },
        {
          label: '调整',
          items: [
            {
              label: '角度 / 去背景…',
              icon: 'magic',
              run: ctx.showImagePanel,
              disabled: !ctx.hasImage,
            },
          ],
        },
        viewGroup,
      ]
    case '裁剪':
      return [
        {
          label: '裁剪',
          items: [{ label: '裁剪…', icon: 'crop', run: ctx.crop, disabled: !ctx.hasImage, tip: '输入比例或拖动边框' }],
        },
        viewGroup,
      ]
    case '视图':
      return [viewGroup, editGroup]
  }
}
