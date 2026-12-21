import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { applyAiPanelPrefs, installScreenTips } from '@easyoffice/ui'
import '@easyoffice/ui/screentip.css'
import '@easyoffice/ui/ai-model-picker.css'
import '@easyoffice/ui/ai-queue-strip.css'
import '@easyoffice/ui/ai-usage.css'
import '@easyoffice/ui/ai-skills.css'
import '@easyoffice/ui/markdown.css'
import '@easyoffice/ui/ai-panel-prefs.css'
import { App } from './App'
import './styles.css'

installScreenTips()
// AI panel preferences follow the shell (side, font size, spellcheck)
void window.imageApi
  ?.getAiPanelPrefs?.()
  .then(applyAiPanelPrefs)
  .catch(() => {})
window.imageApi?.onAiPanelPrefsChanged?.(applyAiPanelPrefs)

const root = document.getElementById('root')
if (!root) throw new Error('missing #root')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
