import type { UpdateUiState, UpdateWindowApi } from '../../shared/update-api'

// exposed by src/preload/update.ts
const api = (window as unknown as { aiOfficeUpdate: UpdateWindowApi }).aiOfficeUpdate

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const headline = el('headline')
const verCurrent = el('ver-current')
const verNew = el('ver-new')
const desc = el('desc')
const progress = el('progress')
const bar = el('bar')
const progressText = el('progress-text')
const percentText = el('percent')
const action = el('action') as HTMLButtonElement
const later = el('later') as HTMLButtonElement
const skip = el('skip') as HTMLButtonElement

let phase: UpdateUiState['phase'] = 'available'

function render(state: UpdateUiState): void {
  phase = state.phase
  const s = state.strings

  document.documentElement.lang = state.lang
  document.title = s.title
  headline.textContent = s.headline
  verCurrent.textContent = `v${state.currentVersion}`
  verNew.textContent = `v${state.version}`
  later.textContent = s.later
  skip.textContent = s.skip ?? ''
  // skip only makes sense for a normal (non-forced) update that is on offer
  skip.style.display = s.skip && !state.forced && state.phase === 'available' ? '' : 'none'

  desc.classList.toggle('error', state.phase === 'error' || state.phase === 'manual')
  const notes = state.notes?.trim() || ''

  switch (state.phase) {
    case 'available':
      desc.textContent = notes || s.desc
      progress.style.display = 'none'
      action.style.display = ''
      action.textContent = s.download
      break
    case 'downloading': {
      desc.textContent = notes || s.desc
      progress.style.display = 'flex'
      action.style.display = 'none'
      const pct = Math.max(0, Math.min(100, Math.round(state.percent)))
      bar.style.width = `${pct}%`
      progressText.textContent = s.downloading
      percentText.textContent = `${pct}%`
      break
    }
    case 'downloaded':
      desc.textContent = state.forced && s.forcedReady ? s.forcedReady : notes || s.desc
      progress.style.display = 'none'
      action.style.display = ''
      action.textContent = s.install
      break
    case 'error':
      desc.textContent = s.failed
      progress.style.display = 'none'
      action.style.display = ''
      action.textContent = s.retry
      break
    case 'manual':
      desc.textContent = state.forced && s.forcedFailed ? s.forcedFailed : s.manualDesc
      progress.style.display = 'none'
      action.style.display = ''
      action.textContent = s.openDownload
      break
  }
}

action.addEventListener('click', () => {
  if (phase === 'downloaded') api.install()
  else if (phase === 'manual') api.openDownload()
  else api.download()
})
later.addEventListener('click', () => api.later())
skip.addEventListener('click', () => api.skip())

api.onState(render)
void api.getState().then((state) => {
  if (state) render(state)
})
