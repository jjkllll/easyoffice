import { useEffect, useState } from 'react'

/** The slice of an app's preload bridge this hook needs. */
interface VoiceSettingsBridge {
  /** any settings payload; only the voice flags are read */
  getAiSettings(): Promise<unknown>
  onAiSettingsChanged?(handler: () => void): () => void
}

interface VoiceFlags {
  voice?:
    | {
        enabled?: boolean
        engine?: 'cloud' | 'local'
        input?: {
          autoCommit?: boolean
          autoStart?: boolean
          continuous?: boolean
          idleSleepMin?: number
          loopbackSuppression?: boolean
          mode?: 'streaming' | 'whole'
        }
      }
    | undefined
}

/** Settings › Voice input as the composer sees it. */
export interface VoiceSettingsState {
  /** master switch: show the microphone at all */
  enabled: boolean
  /** sentence auto-send: commit the transcript and send it without Enter */
  autoCommit: boolean
  engine: 'cloud' | 'local'
  mode: 'streaming' | 'whole'
  /** start listening when the composer is focused */
  autoStart: boolean
  /** keep listening after each sentence */
  continuous: boolean
  /** minutes of silence before a continuous session sleeps (0 = never) */
  idleSleepMin: number
  /** use system playback audio as a reference to suppress media-dominated chunks */
  loopbackSuppression: boolean
}

/**
 * Follows Settings › Voice input live: Settings lives in the shell window, the
 * microphone sits in an editor, and toggling one must reach the other without a
 * reload.
 */
export function useVoiceSettings(bridge: VoiceSettingsBridge): VoiceSettingsState {
  const [state, setState] = useState<VoiceSettingsState>({
    enabled: false,
    autoCommit: false,
    autoStart: false,
    continuous: false,
    loopbackSuppression: false,
    idleSleepMin: 3,
    engine: 'cloud',
    mode: 'whole',
  })
  useEffect(() => {
    let alive = true
    const load = () => {
      void Promise.resolve(bridge.getAiSettings())
        .then((raw) => {
          if (!alive) return
          const settings = raw as VoiceFlags | null | undefined
          setState({
            enabled: settings?.voice?.enabled === true,
            autoCommit: settings?.voice?.input?.autoCommit === true,
            engine: settings?.voice?.engine === 'local' ? 'local' : 'cloud',
            mode: settings?.voice?.input?.mode === 'streaming' ? 'streaming' : 'whole',
            autoStart: settings?.voice?.input?.autoStart === true,
            continuous: settings?.voice?.input?.continuous === true,
            loopbackSuppression: settings?.voice?.input?.loopbackSuppression === true,
            idleSleepMin:
              typeof settings?.voice?.input?.idleSleepMin === 'number'
                ? settings.voice.input.idleSleepMin
                : 3,
          })
        })
        .catch(() => {
          // a bridge that cannot answer simply leaves the button hidden
        })
    }
    load()
    const off = bridge.onAiSettingsChanged?.(load)
    return () => {
      alive = false
      off?.()
    }
  }, [bridge])
  return state
}
