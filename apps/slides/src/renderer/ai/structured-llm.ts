/**
 * Internal slide sub-steps (style, outline, page specs, repair, QC, image pick)
 * are structured JSON tasks. A thinking-by-default model can burn minutes on
 * reasoning for each page without improving the JSON; turn it off when the
 * model supports `none` and the user has not chosen a thinking level for it.
 */
import { thinkingShapeFor } from '@easyoffice/ai-provider/browser'
import type { AiSettings } from '../../shared/ipc'

export function structuredLlmSettings(settings: AiSettings): AiSettings {
  const provider = settings.provider ?? 'easyoffice'
  const config = settings.providers?.[provider]
  if (!config?.model) return settings
  if (config.thinking?.[config.model] !== undefined) return settings
  if (!thinkingShapeFor(config.model).levels.includes('none')) return settings
  return {
    ...settings,
    providers: {
      ...settings.providers,
      [provider]: { ...config, thinking: { ...(config.thinking ?? {}), [config.model]: 'none' } },
    },
  }
}
