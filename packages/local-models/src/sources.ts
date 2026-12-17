import type { DownloadSource, ModelSources, ModelSpec, SourceProbe } from './types'

/**
 * Where the weights come from. ModelScope is domestic and normally fastest in
 * China; HuggingFace is the upstream; a mirror reuses the HuggingFace layout
 * under a user-supplied base URL. The catalogue stores repositories and file
 * names only — URLs are built here so one model can be fetched from either side.
 */

export const HF_BASE = 'https://huggingface.co'
export const MODELSCOPE_FILE_BASE = 'https://modelscope.cn/api/v1/models'

/** One file of a HuggingFace repo (LFS blobs included), resolved to the CDN. */
export function hfFileUrl(repo: string, file: string): string {
  return `${HF_BASE}/${repo}/resolve/main/${encodeURIComponent(file)}`
}

/** One raw file of a ModelScope repo, the spelling the voice models already use. */
export function modelscopeFileUrl(repo: string, file: string): string {
  return `${MODELSCOPE_FILE_BASE}/${repo}/repo?Revision=master&FilePath=${encodeURIComponent(file)}`
}

/** Mirror URLs keep the HuggingFace path under the user's base. */
export function mirrorFileUrl(base: string, repo: string, file: string): string {
  const root = base.replace(/\/+$/, '')
  return `${root}/${repo}/resolve/main/${encodeURIComponent(file)}`
}

/** Which source actually serves this model. */
export type ResolvedSource = 'modelscope' | 'huggingface' | 'mirror'

/** A custom mirror base must be an http(s) URL without credentials/query/fragment. */
export function isValidMirrorBase(raw: string): boolean {
  const value = raw.trim()
  if (!value) return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
  } catch {
    return false
  }
}

/**
 * Pure route choice: an explicit pick wins; 'auto' prefers ModelScope (domestic
 * and usually faster) and falls back when it does not answer. A model without a
 * ModelScope repository can only come from HuggingFace.
 */
export function chooseSource(
  requested: DownloadSource,
  probe: SourceProbe,
  available: { modelscope: boolean },
): ResolvedSource {
  if (requested === 'mirror') return 'mirror'
  if (requested === 'modelscope') return available.modelscope ? 'modelscope' : 'huggingface'
  if (requested === 'huggingface') return 'huggingface'
  if (!available.modelscope) return 'huggingface'
  // nothing answered (a blocked probe is common behind a corporate proxy or in
  // a region where one hub is unreachable): try the domestic copy first
  if (probe.modelscope === null && probe.huggingface === null) return 'modelscope'
  if (probe.modelscope === null) return 'huggingface'
  if (probe.huggingface === null) return 'modelscope'
  return probe.modelscope <= probe.huggingface ? 'modelscope' : 'huggingface'
}

/** Every URL that has to be fetched for one model, in order, for one source. */
export function modelFileUrls(
  spec: ModelSpec,
  source: ResolvedSource,
  mirrorBase = '',
): Array<{ file: string; url: string }> {
  const root = sourceRoot(spec, source)
  if (!root) return []
  return root.files.map((file) => ({
    file,
    url:
      source === 'modelscope'
        ? modelscopeFileUrl(root.repo, file)
        : source === 'mirror'
          ? mirrorFileUrl(mirrorBase, root.repo, file)
          : hfFileUrl(root.repo, file),
  }))
}

function sourceRoot(
  spec: ModelSpec,
  source: ResolvedSource,
): { repo: string; files: string[] } | undefined {
  const map: ModelSources = spec.sources
  if (source === 'modelscope') return map.modelscope
  // a ModelScope-only model has no HuggingFace counterpart; `chooseSource`
  // keeps it on ModelScope, and `modelFileUrls` then returns []
  return map.huggingface
}
