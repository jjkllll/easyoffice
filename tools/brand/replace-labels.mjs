
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = 'D:\\project\\easyoffice3\\apps'
const files = []
function walk(p) {
  let st; try { st = statSync(p) } catch { return }
  if (st.isDirectory()) { for (const e of readdirSync(p)) walk(join(p, e)); return }
  if (p.endsWith('.tsx') || p.endsWith('.ts')) files.push(p)
}
for (const app of readdirSync(ROOT)) walk(join(ROOT, app, 'src', 'renderer'))
let filesChanged = 0
for (const f of files) {
  let t; try { t = readFileSync(f, 'utf8') } catch { continue }
  const before = t
  t = t.split('EasyOffice AI').join('EasyOffice AI')
  t = t.replace(/>\s*EasyOffice\s*</g, '>EasyOffice<')
  t = t.replace(/(<EasyOfficeMark[^>]*\/>\s*)EasyOffice\b/g, '$1EasyOffice')
  if (t !== before) { writeFileSync(f, t, 'utf8'); filesChanged++ }
}
console.log(JSON.stringify({ filesChanged, filesScanned: files.length }))
