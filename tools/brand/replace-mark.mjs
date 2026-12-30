
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
const FILES = [
  'apps/docs/src/renderer/components/icons.tsx',
  'apps/sheets/src/renderer/ribbon-icons.tsx',
  'apps/slides/src/renderer/components/icons.tsx',
  'apps/pdf/src/renderer/ai/AiPanel.tsx',
  'apps/markdown/src/renderer/ai/AiPanel.tsx',
  'apps/html/src/renderer/ai/AiPanel.tsx',
]
const MARK = [
  '    <svg',
  '      width={size}',
  '      height={size}',
  '      viewBox="0 0 130 130"',
  '      fill="none"',
  '      xmlns="http://www.w3.org/2000/svg"',
  '      aria-hidden',
  '    >',
  '      <rect x="8" y="8" width="114" height="114" rx="26" stroke="currentColor" strokeWidth="11" />',
  '      <path',
  '        d="M43 36V94M43 36H90M43 65H79M43 94H90"',
  '        stroke="currentColor"',
  '        strokeWidth="12"',
  '        strokeLinecap="square"',
  '      />',
  '    </svg>',
].join('\n')

let changed = 0
for (const rel of FILES) {
  const p = 'D:/project/easyoffice3/' + rel
  if (!existsSync(p)) { console.log('missing', rel); continue }
  let t = readFileSync(p, 'utf8')
  const fn = t.indexOf('function EasyOfficeMark')
  if (fn < 0) { console.log('no fn', rel); continue }
  const ret = t.indexOf('return (', fn)
  const end = t.indexOf('</svg>', ret)
  if (ret < 0 || end < 0) { console.log('no svg', rel); continue }
  t = t.slice(0, ret) + 'return (\n' + MARK + '\n' + t.slice(end + '</svg>'.length)
  // visible labels
  t = t.split('EasyOffice AI').join('EasyOffice AI')
  t = t.replace(/(<EasyOfficeMark size=\{\d+\} \/>\n\s*)EasyOffice\b/g, '$1EasyOffice')
  writeFileSync(p, t, 'utf8')
  changed++
}
console.log(JSON.stringify({ changed }))
