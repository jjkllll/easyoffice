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
}

const NONE = { type: 'object', properties: {} } as const

const SIZES = {
  type: 'object',
  properties: {
    width: { type: 'number', description: 'target width in pixels' },
    height: { type: 'number', description: 'target height in pixels' },
  },
  required: ['width', 'height'],
} as const

const SYSTEM_PROMPT = `You edit pictures in EasyOffice 图片 through the editor's own commands. Rules:

1. Every edit changes the picture immediately and is undoable as one step; there is no apply button.
   For a destructive intent (crop, resize, cutout, overwrite) say what you are about to do in one
   short sentence, then do it.
2. Use photo_info first when the request depends on the current size, and photo_adjust with the
   documented parameter names — do not invent controls.
3. Prefer the user's own words for looks: "调亮一点" is photo_adjust brightness, "像老照片" is the
   复古 filter. Mention what you changed in one sentence.
4. photo_export opens the export dialog prefilled; the user picks the folder. Say so, never claim
   the file was saved.
5. Anything the tools above do not cover is still reachable: list_commands finds an id and
   run_command opens or runs it through the same callback the ribbon button calls — the crop
   frame, the signature pad, the batch dialog, image size, view zoom, the marking/text/sticker
   panel, resetting all adjustments. Never tell the user to click a button you can run; when a
   command only opens a panel, say what to do there (e.g. "标记面板已打开，选好画笔后可以直接在图上画").
6. "缩小一半" is photo_resize percent 50; "长边不超过 1920" is photo_export maxSide 1920.
7. Answer in the user's language.`

/** tools that need one enum-ish value, so the model cannot invent names */
const ADJUST_PARAMS = ADJUST_CONTROLS.map((control) => control.key)
const FILTER_IDS = FILTER_PRESETS.map((preset) => preset.id)

export function createImageSkill(host: ImageSkillHost): AgentSkill {
  const tools: AgentToolDef[] = [
    {
      name: 'list_commands',
      description:
        'List the editor’s own commands (panels, dialogs, view modes), optionally filtered. Use it to find the id for run_command instead of guessing.',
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
        'Run one of the editor’s own commands by id — the same path a ribbon button takes, so a panel or dialog opens exactly as when clicked. ' +
        'Use it for anything without a dedicated tool: crop frame, signature pad, batch, image size, view zoom, marking panel, reset adjustments…',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
    { name: 'photo_info', description: 'Report the open picture: size, format, adjustments, marks.', inputSchema: { ...NONE } },
    {
      name: 'photo_adjust',
      description: 'Set one colour/tone slider. Values are -100..100 (sharpness and vignette 0..100); 0 is neutral.',
      inputSchema: {
        type: 'object',
        properties: {
          param: { type: 'string', enum: ADJUST_PARAMS },
          value: { type: 'number' },
        },
        required: ['param', 'value'],
      },
    },
    { name: 'photo_auto_enhance', description: 'One-tap enhance: white balance plus a tone stretch.', inputSchema: { ...NONE } },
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
      description: 'Rotate by degrees clockwise; 90/180/270 are exact, other angles grow the canvas.',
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
        'Resample the picture: give width+height in pixels, or percent (e.g. 50 halves it) — the other axis follows the aspect ratio.',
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
      description: 'Change the canvas size without resampling (adds or trims space around the picture).',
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
        'Open the export dialog prefilled with a format and quality; the user still confirms the path.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: [...EXPORT_FORMATS] },
          quality: { type: 'number', description: '10..100' },
          maxSide: { type: 'number', description: 'cap the longest side in pixels' },
        },
      },
    },
    { name: 'photo_undo', description: 'Undo the last edit.', inputSchema: { ...NONE } },
    { name: 'photo_redo', description: 'Redo the last undone edit.', inputSchema: { ...NONE } },
    { name: 'photo_reset', description: 'Throw away every edit and return to the opened picture.', inputSchema: { ...NONE } },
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
          return { output: await host.adjust(param, value), mutated: true, summary: `调整 ${param}` }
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
          return { output: await host.rotate(Number(input.degrees)), mutated: true, summary: '旋转' }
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
              return { output: 'percent must be a positive number', isError: true, summary: '参数无效' }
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
    systemPrompt: SYSTEM_PROMPT,
    tools,
    buildContext: () => host.describeDocument(),
    executeTool,
  }
}
