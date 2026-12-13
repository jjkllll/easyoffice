/**
 * The image editor's command surface as data, so the agent can reach every
 * ribbon button by id (`run_command`) and list what exists (`list_commands`).
 * Each entry calls the same callback the button calls — one door per action.
 */
import type { RibbonContext } from '../ribbon'

export interface ImageCommandDef {
  /** what the command does, in the words the agent should use */
  description: string
  run(ctx: RibbonContext): void
}

export const IMAGE_COMMANDS: Record<string, ImageCommandDef> = {
  'new-canvas': { description: '新建空白画布（尺寸/单位/背景对话框）', run: (c) => c.newCanvas() },
  open: { description: '打开图片（文件对话框）', run: (c) => c.open() },
  export: { description: '导出（格式/质量/尺寸对话框）', run: (c) => c.exportAs() },
  batch: { description: '批量处理对话框（多张压缩 / 转格式）', run: (c) => c.batch() },
  properties: { description: '文件属性（尺寸 / 大小 / EXIF）', run: (c) => c.properties() },
  'layer-new': { description: '新建图层', run: (c) => c.layer('new') },
  'layer-duplicate': { description: '复制图层', run: (c) => c.layer('duplicate') },
  'layer-delete': { description: '删除图层', run: (c) => c.layer('delete') },
  'layer-up': { description: '图层上移', run: (c) => c.layer('up') },
  'layer-down': { description: '图层下移', run: (c) => c.layer('down') },
  'layer-group-new': { description: '新建图层组', run: (c) => c.layer('group') },
  'layer-ungroup': { description: '移出组', run: (c) => c.layer('ungroup') },
  'layer-merge-down': { description: '向下合并', run: (c) => c.layer('mergeDown') },
  'layer-merge-visible': { description: '合并可见图层', run: (c) => c.layer('mergeVisible') },
  'layer-flatten': { description: '拼合图像', run: (c) => c.layer('flatten') },
  'layer-mask-toggle': { description: '添加/删除蒙版', run: (c) => c.layer('maskToggle') },
  /**
   * Reserved: draw a box and generate a picture inside it with a local model.
   * The command exists so the wiring point is fixed; it reports why it cannot run
   * yet instead of pretending a model is installed.
   */
  'region-generate': {
    description: '框选区域内用本地模型生成图片（尚未接入模型）',
    run: (c) => c.regionGenerate(),
  },
  undo: { description: '撤销', run: (c) => c.undo() },
  redo: { description: '重做', run: (c) => c.redo() },
  'actual-size': { description: '视图：实际大小', run: (c) => c.actualSize() },
  fit: { description: '视图：适应窗口', run: (c) => c.fit() },
  'zoom-in': { description: '视图：放大', run: (c) => c.zoomIn() },
  'zoom-out': { description: '视图：缩小', run: (c) => c.zoomOut() },
  shortcuts: { description: '快捷键表', run: (c) => c.showShortcuts() },
  'panel-adjust': { description: '打开调整面板', run: (c) => c.adjust() },
  'panel-filters': { description: '打开滤镜面板', run: (c) => c.showFilters() },
  'panel-mark': { description: '打开操作面板（标记 / 文字 / 贴纸）', run: (c) => c.showMark() },
  'panel-image': { description: '打开图像面板（画布 / 角度 / 去背景）', run: (c) => c.showImagePanel() },
  signature: { description: '签名板', run: (c) => c.signature() },
  'image-size': { description: '图片大小对话框（像素 / 百分比）', run: (c) => c.imageSize() },
  'crop-frame': { description: '进入裁剪框', run: (c) => c.crop() },
  'rotate-left': { description: '向左旋转 90°', run: (c) => c.rotate(3) },
  'rotate-right': { description: '向右旋转 90°', run: (c) => c.rotate(1) },
  'rotate-180': { description: '旋转 180°', run: (c) => c.rotate(2) },
  'flip-horizontal': { description: '水平翻转', run: (c) => c.flip('horizontal') },
  'flip-vertical': { description: '垂直翻转', run: (c) => c.flip('vertical') },
  compare: { description: '按住对比原图（开）', run: (c) => c.compare(true) },
  'compare-off': { description: '结束对比', run: (c) => c.compare(false) },
  'auto-enhance': { description: '一键美化', run: (c) => c.autoEnhance() },
  'reset-adjust': { description: '调整全部重置', run: (c) => c.resetAdjust() },
  'reset-filter': { description: '滤镜重置为原图', run: (c) => c.resetFilter() },
  'clear-strokes': { description: '清除全部标记', run: (c) => c.clearStrokes() },
  'undo-stroke': { description: '撤销最后一笔标记', run: (c) => c.undoStroke() },
  'toggle-ai': { description: '打开 / 收起对话面板', run: (c) => c.toggleAi() },
}

export const IMAGE_COMMAND_IDS: readonly string[] = Object.keys(IMAGE_COMMANDS)
