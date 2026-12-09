import { createRoot } from 'react-dom/client'
import { htmlDir, htmlLang, type Lang } from '@easyoffice/i18n'
import App from './App'
import { LocaleProvider } from './i18n/locale'
import type { UiTheme } from '../shared/ipc'
import '@easyoffice/ui/tokens.css'
import '@easyoffice/ui/screentip.css'
import '@easyoffice/ui/ai-model-picker.css'
import '@easyoffice/ui/ai-queue-strip.css'
import '@easyoffice/ui/ai-usage.css'
import '@easyoffice/ui/ai-skills.css'
import '@easyoffice/ui/color-picker.css'
import '@easyoffice/ui/dropdown.css'
import '@easyoffice/ui/ribbon-collapse.css'
import '@easyoffice/ui/markdown.css'
import '@easyoffice/ui/ai-panel-prefs.css'
import '@easyoffice/ui/ai-scope-quote.css'
import './styles.css'
import { applyAiPanelPrefs, installScreenTips } from '@easyoffice/ui'

installScreenTips()

function applyTheme(theme: UiTheme): void {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', theme)
}

void (async () => {
  const [lang, theme] = await Promise.all([
    window.pdfApi.getLanguage().catch(() => 'zh' as const),
    window.pdfApi.getTheme().catch(() => 'system' as const),
  ])
  document.documentElement.lang = htmlLang(lang as Lang)
  document.documentElement.dir = htmlDir(lang)
  applyTheme(theme)
  window.pdfApi.onThemeChanged(applyTheme)
  await window.pdfApi
    ?.getAiPanelPrefs?.()
    .then(applyAiPanelPrefs)
    .catch(() => {})
  window.pdfApi?.onAiPanelPrefsChanged?.(applyAiPanelPrefs)
  createRoot(document.getElementById('root')!).render(
    <LocaleProvider initial={lang}>
      <App />
    </LocaleProvider>,
  )
})()
