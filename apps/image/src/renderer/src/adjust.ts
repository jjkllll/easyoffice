/**
 * Tone and colour adjustments, as pure pixel maths.
 *
 * Each control is a number in [-100, 100] (0 = untouched) so a slider maps
 * straight onto it and the whole set can be stored in the document as one op.
 * Nothing here touches the DOM: the renderer feeds it ImageData and the unit
 * tests feed it a few pixels.
 */

export interface PixelImage {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface AdjustParams {
  /** exposure in stops, ±2 */
  exposure: number
  brightness: number
  contrast: number
  highlights: number
  shadows: number
  saturation: number
  vibrance: number
  temperature: number
  tint: number
  /** corner darkening */
  vignette: number
  /** unsharp-mask amount */
  sharpness: number
}

export const NEUTRAL: AdjustParams = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  vignette: 0,
  sharpness: 0,
}

/** One row in the adjustments panel: which field, what to call it, its range. */
export interface AdjustControl {
  key: keyof AdjustParams
  label: string
  /** sliders span -100..100 unless noted */
  min?: number
  max?: number
  hint?: string
}

export const ADJUST_CONTROLS: readonly AdjustControl[] = [
  { key: 'exposure', label: '曝光', min: -100, max: 100, hint: '按档（-2 ~ +2 EV）' },
  { key: 'brightness', label: '亮度' },
  { key: 'contrast', label: '对比度' },
  { key: 'highlights', label: '高光' },
  { key: 'shadows', label: '阴影' },
  { key: 'saturation', label: '饱和度' },
  { key: 'vibrance', label: '自然饱和度' },
  { key: 'temperature', label: '色温' },
  { key: 'tint', label: '色调' },
  { key: 'sharpness', label: '锐化', min: 0, max: 100 },
  { key: 'vignette', label: '暗角', min: 0, max: 100 },
]

/** True when no control moves the pixels (the op can be skipped entirely). */
export function isNeutral(params: AdjustParams): boolean {
  return ADJUST_CONTROLS.every((control) => Math.abs(params[control.key]) < 0.01)
}

const clamp255 = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value)

/** Rec. 709 luma, the weight every tool here uses. */
export function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Apply the exposed controls to an RGBA buffer, returning a new one.
 * `maxSide` scales the vignette so it stays a corner effect at any size.
 */
export function applyAdjustments(image: PixelImage, params: AdjustParams): Uint8ClampedArray {
  const { width, height } = image
  const out = new Uint8ClampedArray(image.data)
  if (isNeutral(params)) return out

  const exposureScale = params.exposure === 0 ? 1 : Math.pow(2, (params.exposure / 100) * 2)
  const brightnessOffset = (params.brightness / 100) * 60
  // the classic contrast factor: c of 100 is a strong but not clipping curve
  const contrast = (params.contrast / 100) * 255
  const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast))
  const saturation = 1 + params.saturation / 100
  const vibrance = params.vibrance / 100
  const warm = params.temperature / 100
  const tint = params.tint / 100
  const vignette = params.vignette / 100
  const centreX = (width - 1) / 2
  const centreY = (height - 1) / 2
  const maxRadius = Math.hypot(centreX, centreY) || 1

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) << 2
      let r = out[index] as number
      let g = out[index + 1] as number
      let b = out[index + 2] as number

      // white balance first: it changes what "neutral" means for the rest
      if (warm !== 0 || tint !== 0) {
        r = r * (1 + warm * 0.25)
        b = b * (1 - warm * 0.25)
        g = g * (1 + tint * 0.15)
      }

      if (exposureScale !== 1) {
        r *= exposureScale
        g *= exposureScale
        b *= exposureScale
      }

      if (brightnessOffset !== 0) {
        r += brightnessOffset
        g += brightnessOffset
        b += brightnessOffset
      }

      // highlights / shadows work on the pixel's own luminance, so they lift a
      // dark region without washing the whole picture out
      if (params.highlights !== 0 || params.shadows !== 0) {
        const value = luma(r, g, b) / 255
        if (params.shadows !== 0 && value < 0.5) {
          const weight = (0.5 - value) * 2
          const lift = (params.shadows / 100) * 90 * weight
          r += lift
          g += lift
          b += lift
        }
        if (params.highlights !== 0 && value > 0.5) {
          const weight = (value - 0.5) * 2
          const pull = (params.highlights / 100) * 90 * weight
          r += pull
          g += pull
          b += pull
        }
      }

      if (contrast !== 0) {
        r = contrastFactor * (r - 128) + 128
        g = contrastFactor * (g - 128) + 128
        b = contrastFactor * (b - 128) + 128
      }

      if (saturation !== 1 || vibrance !== 0) {
        const grey = luma(r, g, b)
        let amount = saturation
        if (vibrance !== 0) {
          // vibrance leaves already-saturated pixels alone: weight by headroom
          const current = grey === 0 ? 0 : 1 - Math.abs(Math.max(r, g, b) - Math.min(r, g, b)) / 255
          amount += vibrance * current
        }
        r = grey + (r - grey) * amount
        g = grey + (g - grey) * amount
        b = grey + (b - grey) * amount
      }

      if (vignette !== 0) {
        const distance = Math.hypot(x - centreX, y - centreY) / maxRadius
        const falloff = Math.max(0, distance - 0.55) / 0.45
        const factor = 1 - vignette * falloff * falloff
        r *= factor
        g *= factor
        b *= factor
      }

      out[index] = clamp255(r)
      out[index + 1] = clamp255(g)
      out[index + 2] = clamp255(b)
    }
  }

  if (params.sharpness > 0) return unsharpMask(out, width, height, params.sharpness / 100)
  return out
}

/** 3×3 unsharp mask: `amount` 0..1 mixes the difference back in. */
export function unsharpMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
): Uint8ClampedArray {
  const copy = new Uint8ClampedArray(data)
  const out = new Uint8ClampedArray(data)
  const strength = amount * 1.6
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) << 2
      for (let channel = 0; channel < 3; channel++) {
        const centre = copy[index + channel] as number
        let sum = 0
        let count = 0
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy
          if (ny < 0 || ny >= height) continue
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx
            if (nx < 0 || nx >= width) continue
            sum += copy[((ny * width + nx) << 2) + channel] as number
            count += 1
          }
        }
        const blurred = sum / count
        out[index + channel] = clamp255(centre + (centre - blurred) * strength)
      }
    }
  }
  return out
}

/**
 * One-tap enhance: white balance from the grey-world assumption plus a
 * percentile stretch, expressed as the same params the sliders use so the user
 * can keep tuning afterwards.
 */
export function autoEnhance(image: PixelImage): AdjustParams {
  const histogram = new Uint32Array(256)
  let redSum = 0
  let greenSum = 0
  let blueSum = 0
  const pixels = image.width * image.height
  for (let i = 0; i < pixels; i++) {
    const index = i << 2
    const r = image.data[index] as number
    const g = image.data[index + 1] as number
    const b = image.data[index + 2] as number
    redSum += r
    greenSum += g
    blueSum += b
    histogram[Math.round(luma(r, g, b))] += 1
  }
  if (pixels === 0) return { ...NEUTRAL }

  const percentile = (fraction: number): number => {
    const target = pixels * fraction
    let seen = 0
    for (let value = 0; value < 256; value++) {
      seen += histogram[value] as number
      if (seen >= target) return value
    }
    return 255
  }
  const low = percentile(0.005)
  const high = percentile(0.995)

  // grey world: the average pixel should be neutral, so the channel that is
  // off the average pulls temperature / tint
  const average = (redSum + greenSum + blueSum) / (3 * pixels) || 1
  const warm = (blueSum / pixels - redSum / pixels) / average
  const tintOffset = (greenSum / pixels - (redSum + blueSum) / (2 * pixels)) / average

  // a mid-grey document (low ~ high) needs no stretch
  const spread = Math.max(1, high - low)
  const contrast = Math.round(Math.min(40, Math.max(0, ((200 - spread) / 200) * 60)))
  const brightness = Math.round(Math.min(25, Math.max(-25, ((140 - percentile(0.5)) / 140) * 30)))

  return {
    ...NEUTRAL,
    contrast,
    brightness,
    temperature: Math.round(Math.max(-40, Math.min(40, warm * 90))),
    tint: Math.round(Math.max(-30, Math.min(30, tintOffset * 90))),
  }
}
