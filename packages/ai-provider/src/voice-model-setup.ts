import { basename, join } from 'node:path'
import type { VoiceModelFamily, VoiceModelMeta } from './voice-settings'

/**
 * Turns a model folder into the configuration sherpa-onnx expects. Kept pure
 * (plus node:path) so the file-name rules are unit-tested without a native
 * addon or 1 GB of weights:
 *
 *   - streaming paraformer  encoder + decoder + tokens
 *   - streaming transducer  encoder + decoder + joiner + tokens
 *   - offline paraformer    one *.onnx + tokens
 *   - offline sense voice   one *.onnx + tokens
 *   - punctuation           one *.onnx, no tokens
 *   - FunASR                native .pt weights: cannot run here
 */

export interface VoiceRecognizerSetup {
  /** absolute path of tokens.txt (absent for punctuation) */
  tokens: string
  /** shapes understood by sherpa-onnx-node's OnlineRecognizer/OfflineRecognizer */
  online?: {
    paraformer?: { encoder: string; decoder: string }
    transducer?: { encoder: string; decoder: string; joiner: string }
  }
  offline?: {
    paraformer?: { model: string }
    senseVoice?: { model: string }
  }
  punctuation?: { model: string }
}

const ONNX = /\.onnx$/i

function pick(files: readonly string[], pattern: RegExp): string | undefined {
  return files.find((file) => pattern.test(basename(file)))
}

export function voiceModelRecognizerSetup(
  family: VoiceModelFamily,
  dir: string,
  files: readonly string[],
): VoiceRecognizerSetup | null {
  const absolute = (file: string): string => join(dir, file)
  const tokens = pick(files, /^tokens\.txt$/i)
  const onnx = files.filter((file) => ONNX.test(file))
  const needsTokens = family !== 'punctuation'

  if (family === 'funasr') return null
  if (needsTokens && !tokens) return null

  if (family === 'punctuation') {
    const model = pick(onnx, /^model.*\.onnx$/i) ?? onnx[0]
    return model ? { tokens: '', punctuation: { model: absolute(model) } } : null
  }

  const encoder = pick(onnx, /encoder.*\.onnx$/i)
  const decoder = pick(onnx, /decoder.*\.onnx$/i)
  const joiner = pick(onnx, /joiner.*\.onnx$/i)

  if (family === 'streaming-paraformer') {
    if (!encoder || !decoder) return null
    return {
      tokens: absolute(tokens!),
      online: { paraformer: { encoder: absolute(encoder), decoder: absolute(decoder) } },
    }
  }
  if (family === 'streaming-transducer') {
    if (!encoder || !decoder || !joiner) return null
    return {
      tokens: absolute(tokens!),
      online: {
        transducer: {
          encoder: absolute(encoder),
          decoder: absolute(decoder),
          joiner: absolute(joiner),
        },
      },
    }
  }
  // offline families: one model file, picked by the well-known names
  const model = pick(onnx, /model.*\.onnx$/i) ?? onnx[0]
  if (!model) return null
  return family === 'offline-sense-voice'
    ? { tokens: absolute(tokens!), offline: { senseVoice: { model: absolute(model) } } }
    : { tokens: absolute(tokens!), offline: { paraformer: { model: absolute(model) } } }
}

/** Convenience: setup for a catalog entry, given the file names found in its folder. */
export function voiceModelSetupFor(
  model: VoiceModelMeta,
  dir: string,
  files: readonly string[],
): VoiceRecognizerSetup | null {
  return voiceModelRecognizerSetup(model.family, dir, files)
}
