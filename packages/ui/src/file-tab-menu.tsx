import { useEffect, useRef, useState } from 'react'
import {
  ribbonCommonAr,
  ribbonCommonCs,
  ribbonCommonDe,
  ribbonCommonEn,
  ribbonCommonEs,
  ribbonCommonFr,
  ribbonCommonHe,
  ribbonCommonHi,
  ribbonCommonHu,
  ribbonCommonId,
  ribbonCommonIt,
  ribbonCommonJa,
  ribbonCommonKo,
  ribbonCommonMs,
  ribbonCommonNl,
  ribbonCommonPl,
  ribbonCommonPt,
  ribbonCommonRu,
  ribbonCommonTh,
  ribbonCommonTr,
  ribbonCommonVi,
  ribbonCommonZh,
  ribbonCommonzhTW,
  getUiLang,
} from '@easyoffice/i18n'

/** One entry of the file menu; `separatorBefore` draws a rule above it. */
export interface FileMenuItem {
  label: string
  /** shown right-aligned, e.g. "Ctrl+S" */
  shortcut?: string
  disabled?: boolean
  separatorBefore?: boolean
  run: () => void
}

/** The "文件" tab label in the current UI language (the shared ribbon table). */
export function fileTabLabel(): string {
  const lang = getUiLang()
  const table =
    {
      zh: ribbonCommonZh,
      en: ribbonCommonEn,
      ja: ribbonCommonJa,
      ko: ribbonCommonKo,
      fr: ribbonCommonFr,
      de: ribbonCommonDe,
      es: ribbonCommonEs,
      th: ribbonCommonTh,
      id: ribbonCommonId,
      ru: ribbonCommonRu,
      ar: ribbonCommonAr,
      pt: ribbonCommonPt,
      it: ribbonCommonIt,
      pl: ribbonCommonPl,
      cs: ribbonCommonCs,
      nl: ribbonCommonNl,
      ms: ribbonCommonMs,
      he: ribbonCommonHe,
      hi: ribbonCommonHi,
      'zh-TW': ribbonCommonzhTW,
      vi: ribbonCommonVi,
      tr: ribbonCommonTr,
      hu: ribbonCommonHu,
    }[lang] ?? ribbonCommonZh
  return table.ribbonTabFile
}

/**
 * The blue "文件" tab every Word-style ribbon starts with: a dropdown holding
 * the file-level commands (open / save / save as / print / export).
 *
 * The tab is skipped on macOS, exactly like the docs and slides ribbons: there
 * the file commands live in the application menu.
 */
export function FileTabMenu({ items }: { items: readonly FileMenuItem[] }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const isMac = navigator.platform.toLowerCase().includes('mac')
  if (isMac) return null

  return (
    <div className="file-tab-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`ribbon-tab ribbon-tab-file${open ? ' open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {fileTabLabel()}
      </button>
      {open && (
        <div className="file-menu" role="menu">
          {items.map((item) => (
            <div key={item.label} className={item.separatorBefore ? 'file-menu-sep' : undefined}>
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.run()
                }}
              >
                {item.label}
                {item.shortcut && <span className="file-menu-key">{item.shortcut}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
