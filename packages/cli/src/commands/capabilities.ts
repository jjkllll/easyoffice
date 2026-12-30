import {
  activeMediaProvider,
  activeSearchProvider,
  cloudToolsEnabled,
  imageGenerationAvailable,
  mediaAnalysisAvailable,
} from '@easyoffice/ai-provider'
import { hasGskAuth, readAiSettingsFile } from '@easyoffice/ai-search'
import { aiSettingsPath, prepareCloud } from '../cloud'
import { installedFontMenu } from '../formats/font-menu'
import type { CommandDef } from '../registry'
import { appLaunch } from '../resources'

/**
 * What the cloud commands can do on this machine, decided from EasyOffice's
 * own settings without a network call: a EasyOffice login with cloud tools on,
 * a BYOK key, or explicitly selected free Parallel search. Unkeyed fallbacks in the
 * default chain (free Parallel MCP, DuckDuckGo) do not count as configured. Agents
 * check this once before planning work that needs photos or web facts.
 */
export const capabilitiesCommand: CommandDef = {
  name: 'capabilities',
  summary:
    'Report which cloud features (search, image search, image generation, media analysis) are configured in EasyOffice, whether the app is installed, and the font families a deck style can name.',
  usage: 'capabilities',
  async run(_args, ctx) {
    await prepareCloud(ctx.env)
    const settings = readAiSettingsFile(aiSettingsPath(ctx.env))
    const gsk = hasGskAuth() && cloudToolsEnabled(settings)
    const searchProvider = activeSearchProvider(settings)
    const gskSearch = gsk && searchProvider === 'easyoffice'
    const customSearch = searchProvider !== 'easyoffice'
    const search = gskSearch || customSearch
    const keyedImageSearch =
      searchProvider === 'serper' || searchProvider === 'serply' || searchProvider === 'searchapi'
    const imageSearch = gskSearch || keyedImageSearch
    const imageGeneration = imageGenerationAvailable(settings, hasGskAuth())
    const mediaAnalysis = mediaAnalysisAvailable(settings, hasGskAuth())
    const via = (byok: string | null | undefined) => (byok ? byok : gsk ? 'easyoffice' : null)
    const detail = {
      search: {
        available: search,
        via: customSearch ? searchProvider : gskSearch ? 'easyoffice' : null,
      },
      image_search: {
        available: imageSearch,
        via: keyedImageSearch ? searchProvider : gskSearch ? 'easyoffice' : null,
      },
      image_generation: {
        available: imageGeneration,
        via: imageGeneration ? via(activeMediaProvider(settings, 'image')) : null,
      },
      media_analysis: {
        available: mediaAnalysis,
        via: mediaAnalysis ? via(activeMediaProvider(settings, 'analysis')) : null,
      },
      app: { available: appLaunch(ctx.env) !== null },
      fonts: installedFontMenu(),
      settings_path: aiSettingsPath(ctx.env),
    }
    const on = Object.entries(detail)
      .filter(([, v]) => (v as { available?: boolean }).available === true)
      .map(([k]) => k)
    return {
      summary: on.length
        ? `configured: ${on.join(', ')}`
        : 'no cloud feature configured; the app is not installed',
      detail,
    }
  },
}
