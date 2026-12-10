/**
 * Filter presets: each one is a named adjustment recipe plus an optional
 * monochrome/sepia mix, so a preset and the sliders use the same maths and the
 * strength slider is a straight blend toward the original.
 */
import { NEUTRAL, applyAdjustments, luma, type AdjustParams, type PixelImage } from './adjust'

export interface FilterPreset {
  id: string
  label: string
  /** slider values the preset starts from */
  params: AdjustParams
  /** 0..1 grayscale mix */
  monochrome?: number
  /** 0..1 sepia mix */
  sepia?: number
}

export const FILTER_PRESETS: readonly FilterPreset[] = [
  {
    id: 'original',
    label: '原图',
    params: { ...NEUTRAL },
  },
  {
    id: 'mono',
    label: '黑白',
    params: { ...NEUTRAL, contrast: 12 },
    monochrome: 1,
  },
  {
    id: 'cool',
    label: '冷调',
    params: { ...NEUTRAL, temperature: -35, saturation: 6, contrast: 6 },
  },
  {
    id: 'warm',
    label: '暖调',
    params: { ...NEUTRAL, temperature: 32, saturation: 4, brightness: 3 },
  },
  {
    id: 'vintage',
    label: '复古',
    params: { ...NEUTRAL, contrast: -8, shadows: 16, saturation: -10 },
    sepia: 0.55,
  },
  {
    id: 'film',
    label: '胶片',
    params: { ...NEUTRAL, contrast: 22, saturation: -14, shadows: 18, highlights: -10 },
  },
  {
    id: 'fresh',
    label: '清新',
    params: { ...NEUTRAL, brightness: 8, saturation: 18, temperature: -8, contrast: 6 },
  },
  {
    id: 'punch',
    label: '强对比',
    params: { ...NEUTRAL, contrast: 45, saturation: 10 },
  },
  {
    id: 'faded',
    label: '褪色',
    params: { ...NEUTRAL, contrast: -22, saturation: -28, shadows: 24 },
  },
]

export function presetById(id: string): FilterPreset {
  return FILTER_PRESETS.find((preset) => preset.id === id) ?? (FILTER_PRESETS[0] as FilterPreset)
}

/** scale every control by `amount` (0 keeps the picture, 1 is the full preset) */
function scaleParams(params: AdjustParams, amount: number): AdjustParams {
  const scaled = { ...NEUTRAL }
  for (const key of Object.keys(NEUTRAL) as Array<keyof AdjustParams>) {
    scaled[key] = params[key] * amount
  }
  return scaled
}

/**
 * `strength` is 0..100: at 0 the input comes back, at 100 the full preset.
 * The recipe runs first, then the mono/sepia mix blends toward the result.
 */
export function applyFilter(
  image: PixelImage,
  presetId: string,
  strength = 100,
): Uint8ClampedArray {
  const preset = presetById(presetId)
  const amount = Math.min(1, Math.max(0, strength / 100))
  if (preset.id === 'original' || amount === 0) return new Uint8ClampedArray(image.data)

  const out = applyAdjustments(image, scaleParams(preset.params, amount))
  const mixMono = (preset.monochrome ?? 0) * amount
  const mixSepia = (preset.sepia ?? 0) * amount
  if (mixMono === 0 && mixSepia === 0) return out

  for (let i = 0; i < out.length; i += 4) {
    const r = out[i] as number
    const g = out[i + 1] as number
    const b = out[i + 2] as number
    if (mixMono > 0) {
      const grey = luma(r, g, b)
      out[i] = r + (grey - r) * mixMono
      out[i + 1] = g + (grey - g) * mixMono
      out[i + 2] = b + (grey - b) * mixMono
    }
    if (mixSepia > 0) {
      const sr = 0.393 * r + 0.769 * g + 0.189 * b
      const sg = 0.349 * r + 0.686 * g + 0.168 * b
      const sb = 0.272 * r + 0.534 * g + 0.131 * b
      out[i] = (out[i] as number) + (sr - (out[i] as number)) * mixSepia
      out[i + 1] = (out[i + 1] as number) + (sg - (out[i + 1] as number)) * mixSepia
      out[i + 2] = (out[i + 2] as number) + (sb - (out[i + 2] as number)) * mixSepia
    }
  }
  return out
}
