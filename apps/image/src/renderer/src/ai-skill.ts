/**
 * The image editor's agent skill: the tools the AI panel exposes, each one a
 * command the UI itself performs. Nothing here touches a canvas directly — the
 * host (`App.tsx`) applies the op, so a tool and a ribbon button take the same
 * path and undo works the same way.
 */
import type { AgentSkill, AgentToolCall, AgentToolDef, ToolExecution } from '@easyoffice/agent-core'
import { ADJUST_CONTROLS, NEUTRAL, type AdjustParams } from './adjust'
import { FILTER_PRESETS } from './filters'
import { EXPORT_FORMATS, type ExportFormat } from './export'
import { BLEND_MODES } from './layers'

export interface ImageSkillHost {
  /** one line about the open picture, for the per-turn context */
  describeDocument(): string
  adjust(param: keyof AdjustParams, value: number): Promise<string>
  autoEnhance(): Promise<string>
  filter(preset: string, strength: number): Promise<string>
  crop(rect: { x: number; y: number; width: number; height: number }): Promise<string>
  rotate(degrees: number): Promise<string>
  flip(axis: 'horizontal' | 'vertical'): Promise<string>
  resize(width: number, height: number): Promise<string>
  canvas(
    width: number,
    height: number,
    anchor: 'center' | 'top-left',
    fill: string,
  ): Promise<string>
  cutout(tolerance: number): Promise<string>
  exportImage(format: ExportFormat, quality: number, maxSide?: number): Promise<string>
  /**
   * Run one of the editor's own commands by id — the same callbacks the ribbon
   * buttons use, so panels, dialogs and view modes open exactly as when clicked.
   */
  runCommand(id: string): Promise<string>
  /** Every command id this build offers, for list_commands. */
  commandIds(): readonly string[]
  undo(): Promise<string>
  redo(): Promise<string>
  reset(): Promise<string>
  info(): Promise<Record<string, unknown>>
  /** a blank document sized in the unit the user spoke; returns what was created */
  newCanvas(request: {
    width: number
    height: number
    unit?: 'px' | 'mm' | 'cm' | 'in'
    dpi?: number
    background?: string
  }): Promise<string>
  /** the layer stack, top first, with what the model needs to talk about it */
  layers(): Array<{
    name: string
    kind: 'layer' | 'group'
    visible: boolean
    locked: string
    opacity: number
    blend: string
    hasMask: boolean
    active: boolean
  }>
  /**
   * One layer-stack command. Actions mirror the panel's buttons, so a sentence and
   * a click take the same path.
   */
  layerCommand(
    action:
      | 'new'
      | 'duplicate'
      | 'delete'
      | 'up'
      | 'down'
      | 'group'
      | 'ungroup'
      | 'mergeDown'
      | 'mergeVisible'
      | 'flatten'
      | 'maskAdd'
      | 'maskDelete'
      | 'maskToggle',
    options?: { name?: string },
  ): Promise<string>
  /** visible / locked / opacity / blend / name on the active (or named) layer */
  layerState(options: {
    name?: string
    visible?: boolean
    locked?: string
    opacity?: number
    blend?: string
  }): Promise<string>
  /** Local decision model enabled: append the decide line to the system prompt. */
  decisionEnabled?(): boolean
  /** Generate a new picture with the local image model and open it in the editor. */
  generate(request: {
    prompt: string
    negativePrompt?: string
    width?: number
    height?: number
    steps?: number
  }): Promise<string>
}

const NONE = { type: 'object', properties: {} } as const

const SYSTEM_PROMPT = [
  "You edit pictures in EasyOffice 图片 through the editor's own commands.",
  '- Every edit changes the picture immediately and is undoable as one step; there is no apply button. For a destructive intent (crop, resize, cutout, overwrite) say what you are about to do in one short sentence, then do it.',
  '- Use photo_info first when the request depends on current size; use photo_adjust with documented parameter names — never invent controls.',
  '- Prefer the user\'s words for looks: "调亮一点" is photo_adjust brightness, "像老照片" is the 复古 filter. Mention what you changed in one sentence.',
  '- photo_export opens the export dialog prefilled; the user picks the folder. Say so; never claim the file was saved.',
  '- Anything without a dedicated tool is reachable via list_commands (find id) and run_command (same ribbon callback: crop frame, signature pad, batch dialog, image size, view zoom, marking/text/sticker panel, reset adjustments). Never tell the user to click a button you can run; if a command only opens a panel, say what to do there.',
  '- "缩小一半" is photo_resize percent 50; "长边不超过 1920" is photo_export maxSide 1920; "导出 PDF / 转成 PDF" is photo_export format "pdf" (single-page PDF fitted to the image at 96 DPI).',
  '- Layers: every edit lands on the ACTIVE layer. Call photo_layers first for layer requests ("在上面再加一层", "把这个图层隐藏", "合并可见", "加个蒙版"), then photo_layer / photo_layer_state. Canvas tools (crop/rotate/flip/canvas size) change all layers; adjust/filter/mark/cutout only the active one. A blank document is photo_new_canvas with the user\'s unit (px, mm, cm, in; mm/cm/in use dpi, default 72). Layer-stack changes are undoable; name the touched layer in the reply.',
  '- photo_generate creates a brand-new picture with the local image model (only this app can call it) and opens it, replacing the current document. width/height are pixels, multiples of 64 (default from saved size setting); say the size you are generating when unspecified.',
  '- Answer in the user\'s language.',
].join('\n')

/** Local decision routing line: appended only while the local decision model is enabled. */
export const IMAGE_DECIDE_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic action (rotate or rotate + enhance), call decide(intent=<verbatim request>), never invent parameters; on fallback/ask/disabled/shadow use normal tools or ask.'

/** tools that need one enum-ish value, so the model cannot invent names */
const ADJUST_PARAMS = ADJUST_CONTROLS.map((control) => control.key)
const FILTER_IDS = FILTER_PRESETS.map((preset) => preset.id)

export function createImageSkill(host: ImageSkillHost): AgentSkill {
  const tools: AgentToolDef[] = [
    {
      name: 'list_commands',
      description:
        'List editor command ids (panels, dialogs, view modes), optionally filtered, for run_command.',
      inputSchema: {
        type: 'object',
        properties: {
          filter: { type: 'string' },
          limit: { type: 'integer', description: 'default 60' },
        },
      },
    },
    {
      name: 'run_command',
      description:
        'Run an editor command by id (same as a ribbon click): panels/dialogs (crop frame, signature, batch, image size, zoom, marking, reset adjustments…).',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
    {
      name: 'photo_new_canvas',
      description:
        'Start a blank document (replaces the open one). width/height in unit (px default; mm/cm/in need dpi, default 72); background "" transparent, "#ffffff" white or hex.',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number' },
          height: { type: 'number' },
          unit: { type: 'string', enum: ['px', 'mm', 'cm', 'in'] },
          dpi: { type: 'number' },
          background: { type: 'string' },
        },
        required: ['width', 'height'],
      },
    },
    {
      name: 'photo_layers',
      description:
        'List the layer stack (top first): name, kind, visibility, lock, opacity, blend, mask, which one is active.',
      inputSchema: { ...NONE },
    },
    {
      name: 'photo_layer',
      description:
        'Change the layer stack like the panel buttons: new, duplicate, delete, up/down, group/ungroup, mergeDown, mergeVisible, flatten, maskAdd/maskDelete/maskToggle. Undoable except mask painting.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'new',
              'duplicate',
              'delete',
              'up',
              'down',
              'group',
              'ungroup',
              'mergeDown',
              'mergeVisible',
              'flatten',
              'maskAdd',
              'maskDelete',
              'maskToggle',
            ],
          },
          name: { type: 'string', description: 'new/renamed layer name' },
        },
        required: ['action'],
      },
    },
    {
      name: 'photo_layer_state',
      description:
        'Set active/named layer properties: visible, locked (none/all/position/alpha), opacity 0..1, blend, name.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'layer name; omit active' },
          visible: { type: 'boolean' },
          locked: { type: 'string', enum: ['none', 'all', 'position', 'alpha'] },
          opacity: { type: 'number' },
          blend: {
            type: 'string',
            enum: BLEND_MODES,
          },
        },
      },
    },
    {
      name: 'photo_info',
      description: 'Report the open picture: size, format, adjustments, marks.',
      inputSchema: { ...NONE },
    },
    {
      name: 'photo_adjust',
      description:
        'Set one colour/tone slider. Values are -100..100 (sharpness and vignette 0..100); 0 is neutral.',
      inputSchema: {
        type: 'object',
        properties: {
          param: { type: 'string', enum: ADJUST_PARAMS },
          value: { type: 'number' },
        },
        required: ['param', 'value'],
      },
    },
    {
      name: 'photo_auto_enhance',
      description: 'One-tap enhance: white balance plus a tone stretch.',
      inputSchema: { ...NONE },
    },
    {
      name: 'photo_filter',
      description: `Apply a named look. Presets: ${FILTER_IDS.join(', ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          preset: { type: 'string', enum: FILTER_IDS },
          strength: { type: 'number', description: '0..100, default 100' },
        },
        required: ['preset'],
      },
    },
    {
      name: 'photo_crop',
      description: 'Keep only a rectangle of the picture (document pixels).',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
        },
        required: ['x', 'y', 'width', 'height'],
      },
    },
    {
      name: 'photo_rotate',
      description:
        'Rotate by degrees clockwise; 90/180/270 are exact, other angles grow the canvas.',
      inputSchema: {
        type: 'object',
        properties: { degrees: { type: 'number', description: '-360..360' } },
        required: ['degrees'],
      },
    },
    {
      name: 'photo_flip',
      description: 'Mirror the picture.',
      inputSchema: {
        type: 'object',
        properties: { axis: { type: 'string', enum: ['horizontal', 'vertical'] } },
        required: ['axis'],
      },
    },
    {
      name: 'photo_resize',
      description:
        'Resample: width+height in pixels or percent (50 halves); the other axis follows aspect ratio.',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number', description: 'target width in pixels' },
          height: { type: 'number', description: 'target height in pixels' },
          percent: { type: 'number', description: 'scale in percent, e.g. 50 or 200' },
        },
      },
    },
    {
      name: 'photo_canvas',
      description:
        'Change canvas size without resampling (adds/trims space around the picture).',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number' },
          height: { type: 'number' },
          anchor: { type: 'string', enum: ['center', 'top-left'] },
          fill: { type: 'string', description: "'' for transparent, or '#ffffff'" },
        },
        required: ['width', 'height'],
      },
    },
    {
      name: 'photo_cutout',
      description: 'Remove the background: flood from the edges, keep the subject.',
      inputSchema: {
        type: 'object',
        properties: { tolerance: { type: 'number', description: '1..100, default 30' } },
      },
    },
    {
      name: 'photo_export',
      description:
        'Open export dialog prefilled with format/quality; user confirms path. Formats png/jpeg/webp/pdf (single-page PDF at 96 DPI).',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: [...EXPORT_FORMATS] },
          quality: { type: 'number', description: '10..100' },
          maxSide: { type: 'number', description: 'cap the longest side in pixels' },
        },
      },
    },
    {
      name: 'photo_generate',
      description:
        'Generate a new picture with the local image model and open it (replaces document). width/height pixels (multiples of 64, 64..2048); default saved size.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'picture description' },
          negativePrompt: { type: 'string', description: 'negative prompt' },
          width: { type: 'integer', description: 'pixels, multiple of 64' },
          height: { type: 'integer', description: 'pixels, multiple of 64' },
          steps: { type: 'integer', description: '1..60 sampling steps' },
        },
        required: ['prompt'],
      },
    },
    { name: 'photo_undo', description: 'Undo the last edit.', inputSchema: { ...NONE } },
    { name: 'photo_redo', description: 'Redo the last undone edit.', inputSchema: { ...NONE } },
    {
      name: 'photo_reset',
      description: 'Throw away every edit and return to the opened picture.',
      inputSchema: { ...NONE },
    },
  ]

  const executeTool = async (call: AgentToolCall): Promise<ToolExecution> => {
    const input = call.input ?? {}
    try {
      switch (call.name) {
        case 'list_commands': {
          const filter = String(input.filter ?? '').toLowerCase()
          const limit = Math.max(1, Math.min(200, Number(input.limit ?? 60)))
          const all = [...host.commandIds()].sort()
          const ids = filter ? all.filter((id) => id.toLowerCase().includes(filter)) : all
          const shown = ids.slice(0, limit)
          return {
            output: shown.length
              ? `${shown.length}${ids.length > shown.length ? `/${ids.length}` : ''} 个命令：${shown.join(', ')}`
              : `没有匹配「${filter}」的命令`,
            summary: `列出命令 ${shown.length} 个`,
          }
        }
        case 'run_command': {
          const id = String(input.id ?? '').trim()
          if (!id) {
            return { output: 'id must not be empty', isError: true, summary: '参数无效' }
          }
          const known = host.commandIds()
          if (!known.includes(id)) {
            return {
              output: `没有「${id}」这个命令（先用 list_commands 查）`,
              isError: true,
              summary: '命令不存在',
            }
          }
          return { output: await host.runCommand(id), mutated: true, summary: `执行 ${id}` }
        }
        case 'photo_new_canvas': {
          const unit =
            input.unit === 'mm' || input.unit === 'cm' || input.unit === 'in' ? input.unit : 'px'
          const result = await host.newCanvas({
            width: Number(input.width),
            height: Number(input.height),
            unit,
            ...(Number.isFinite(Number(input.dpi)) ? { dpi: Number(input.dpi) } : {}),
            ...(typeof input.background === 'string' ? { background: input.background } : {}),
          })
          return { output: result, mutated: true, summary: '新建画布' }
        }
        case 'photo_layers':
          return {
            output: JSON.stringify(host.layers(), null, 0),
            summary: '读取图层',
          }
        case 'photo_layer': {
          const action = String(input.action ?? '')
          const allowed = [
            'new',
            'duplicate',
            'delete',
            'up',
            'down',
            'group',
            'ungroup',
            'mergeDown',
            'mergeVisible',
            'flatten',
            'maskAdd',
            'maskDelete',
            'maskToggle',
          ]
          if (!allowed.includes(action)) {
            return { output: `unknown layer action: ${action}`, isError: true, summary: '参数无效' }
          }
          const result = await host.layerCommand(
            action as Parameters<ImageSkillHost['layerCommand']>[0],
            typeof input.name === 'string' ? { name: input.name } : undefined,
          )
          return { output: result, mutated: true, summary: `图层：${action}` }
        }
        case 'photo_layer_state': {
          const locked =
            input.locked === 'all' || input.locked === 'position' || input.locked === 'alpha'
              ? input.locked
              : input.locked === 'none'
                ? 'none'
                : undefined
          const result = await host.layerState({
            ...(typeof input.name === 'string' ? { name: input.name } : {}),
            ...(typeof input.visible === 'boolean' ? { visible: input.visible } : {}),
            ...(locked ? { locked } : {}),
            ...(Number.isFinite(Number(input.opacity)) ? { opacity: Number(input.opacity) } : {}),
            ...(typeof input.blend === 'string' ? { blend: input.blend } : {}),
          })
          return { output: result, summary: '更新图层属性' }
        }
        case 'photo_info':
          return { output: JSON.stringify(await host.info()), summary: '读取图片信息' }
        case 'photo_adjust': {
          const param = String(input.param ?? '') as keyof AdjustParams
          if (!(param in NEUTRAL)) {
            return { output: `unknown parameter ${param}`, isError: true, summary: '参数不存在' }
          }
          const value = Number(input.value)
          if (!Number.isFinite(value)) {
            return { output: 'value must be a number', isError: true, summary: '参数无效' }
          }
          return {
            output: await host.adjust(param, value),
            mutated: true,
            summary: `调整 ${param}`,
          }
        }
        case 'photo_auto_enhance':
          return { output: await host.autoEnhance(), mutated: true, summary: '自动增强' }
        case 'photo_filter':
          return {
            output: await host.filter(String(input.preset), Number(input.strength ?? 100)),
            mutated: true,
            summary: '应用滤镜',
          }
        case 'photo_crop':
          return {
            output: await host.crop({
              x: Number(input.x),
              y: Number(input.y),
              width: Number(input.width),
              height: Number(input.height),
            }),
            mutated: true,
            summary: '裁剪',
          }
        case 'photo_rotate':
          return {
            output: await host.rotate(Number(input.degrees)),
            mutated: true,
            summary: '旋转',
          }
        case 'photo_flip':
          return {
            output: await host.flip(input.axis === 'vertical' ? 'vertical' : 'horizontal'),
            mutated: true,
            summary: '翻转',
          }
        case 'photo_resize': {
          // percent scales both axes; the document size decides what it lands on
          if (input.percent !== undefined) {
            const percent = Number(input.percent)
            if (!Number.isFinite(percent) || percent <= 0) {
              return {
                output: 'percent must be a positive number',
                isError: true,
                summary: '参数无效',
              }
            }
            const size = (await host.info()) as { width?: number; height?: number }
            const width = Math.max(1, Math.round(((size.width ?? 0) * percent) / 100))
            const height = Math.max(1, Math.round(((size.height ?? 0) * percent) / 100))
            if (!size.width || !size.height) {
              return { output: '没有打开的图片', isError: true, summary: '参数无效' }
            }
            return {
              output: await host.resize(width, height),
              mutated: true,
              summary: `缩放到 ${percent}%`,
            }
          }
          return {
            output: await host.resize(Number(input.width), Number(input.height)),
            mutated: true,
            summary: '调整大小',
          }
        }
        case 'photo_canvas':
          return {
            output: await host.canvas(
              Number(input.width),
              Number(input.height),
              input.anchor === 'top-left' ? 'top-left' : 'center',
              typeof input.fill === 'string' ? input.fill : '',
            ),
            mutated: true,
            summary: '画布大小',
          }
        case 'photo_cutout':
          return {
            output: await host.cutout(Number(input.tolerance ?? 30)),
            mutated: true,
            summary: '去背景',
          }
        case 'photo_export': {
          const format = (EXPORT_FORMATS as readonly string[]).includes(String(input.format))
            ? (String(input.format) as ExportFormat)
            : 'jpeg'
          const maxSide = Number(input.maxSide)
          return {
            output: await host.exportImage(
              format,
              Number(input.quality ?? 90) / 100,
              Number.isFinite(maxSide) && maxSide > 0 ? maxSide : undefined,
            ),
            summary: '打开导出对话框',
          }
        }
        case 'photo_generate': {
          const prompt = String(input.prompt ?? '').trim()
          if (!prompt) {
            return { output: 'prompt must not be empty', isError: true, summary: '参数无效' }
          }
          const result = await host.generate({
            prompt,
            ...(typeof input.negativePrompt === 'string'
              ? { negativePrompt: input.negativePrompt }
              : {}),
            ...(Number.isFinite(Number(input.width)) ? { width: Number(input.width) } : {}),
            ...(Number.isFinite(Number(input.height)) ? { height: Number(input.height) } : {}),
            ...(Number.isFinite(Number(input.steps)) ? { steps: Number(input.steps) } : {}),
          })
          return { output: result, mutated: true, summary: '本地生图' }
        }
        case 'photo_undo':
          return { output: await host.undo(), mutated: true, summary: '撤销' }
        case 'photo_redo':
          return { output: await host.redo(), mutated: true, summary: '重做' }
        case 'photo_reset':
          return { output: await host.reset(), mutated: true, summary: '重置' }
        default:
          return { output: `unknown tool ${call.name}`, isError: true, summary: '未知工具' }
      }
    } catch (error) {
      return { output: String(error).slice(0, 200), isError: true, summary: '执行失败' }
    }
  }

  return {
    id: 'image',
    get systemPrompt() {
      const base = SYSTEM_PROMPT.trimEnd()
      return host.decisionEnabled?.() === true ? `${base}\n${IMAGE_DECIDE_LINE}` : base
    },
    tools,
    buildContext: () => host.describeDocument(),
    executeTool,
  }
}
