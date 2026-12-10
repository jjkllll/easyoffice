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
5. Answer in the user's language.`

/** tools that need one enum-ish value, so the model cannot invent names */
const ADJUST_PARAMS = ADJUST_CONTROLS.map((control) => control.key)
const FILTER_IDS = FILTER_PRESETS.map((preset) => preset.id)

export function createImageSkill(host: ImageSkillHost): AgentSkill {
  const tools: AgentToolDef[] = [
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
    { name: 'photo_resize', description: 'Resample the picture to a new pixel size.', inputSchema: { ...SIZES } },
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
        case 'photo_resize':
          return {
            output: await host.resize(Number(input.width), Number(input.height)),
            mutated: true,
            summary: '调整大小',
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
