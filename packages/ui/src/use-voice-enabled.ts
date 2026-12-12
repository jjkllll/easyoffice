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
        input?: { autoCommit?: boolean; mode?: 'streaming' | 'sentence' | 'whole' }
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
  mode: 'streaming' | 'sentence' | 'whole'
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
    engine: 'cloud',
    mode: 'sentence',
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
            mode:
              settings?.voice?.input?.mode === 'streaming' ||
              settings?.voice?.input?.mode === 'whole'
                ? settings.voice.input.mode
                : 'sentence',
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
