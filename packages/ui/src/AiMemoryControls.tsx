import React from 'react'

export interface AiMemoryControlsProps {
  readonly lang: string
  readonly semanticMemory: boolean
  readonly onToggleSemanticMemory: () => void
  readonly onClearMemory: () => void
}

const LABELS = {
  zh: {
    on: '语义记忆：开',
    off: '语义记忆：关',
    clear: '清除记忆',
    clearTip: '清除当前文件的任务记忆和请求指标',
  },
  'zh-TW': {
    on: '語意記憶：開',
    off: '語意記憶：關',
    clear: '清除記憶',
    clearTip: '清除目前檔案的任務記憶與請求指標',
  },
  en: {
    on: 'Semantic memory: on',
    off: 'Semantic memory: off',
    clear: 'Clear memory',
    clearTip: 'Clear task memory and request metrics for this file',
  },
} as const

function labelsFor(lang: string) {
  if (lang === 'zh') return LABELS.zh
  if (lang === 'zh-TW') return LABELS['zh-TW']
  return LABELS.en
}

function MemoryIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5.2 6.2h5.6M5.2 9.8h5.6M8 4.5v7" />
    </svg>
  )
}

function ClearMemoryIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden>
      <path d="M3.2 4.4h9.6M6.2 4.4V3a.7.7 0 0 1 .7-.7h2.2a.7.7 0 0 1 .7.7v1.4" />
      <path d="M4.4 4.4l.6 8.1a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.1" />
    </svg>
  )
}

/** Header controls shared by editor AI panels: semantic-memory gate + clear task memory/metrics. */
export function AiMemoryControls({
  lang,
  semanticMemory,
  onToggleSemanticMemory,
  onClearMemory,
}: AiMemoryControlsProps): React.JSX.Element {
  const labels = labelsFor(lang)
  return (
    <>
      <button
        type="button"
        className="ai-header-btn"
        aria-pressed={semanticMemory === true}
        data-tip={semanticMemory ? labels.on : labels.off}
        aria-label={semanticMemory ? labels.on : labels.off}
        onClick={onToggleSemanticMemory}
      >
        <MemoryIcon size={15} />
      </button>
      <button
        type="button"
        className="ai-header-btn"
        data-tip={labels.clearTip}
        aria-label={labels.clear}
        onClick={onClearMemory}
      >
        <ClearMemoryIcon size={15} />
      </button>
    </>
  )
}
