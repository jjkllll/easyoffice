
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = 'D:\\project\\easyoffice3'
const targets = []
function walk(p) {
  let st; try { st = statSync(p) } catch { return }
  if (st.isDirectory()) { for (const e of readdirSync(p)) walk(join(p, e)) } else if (p.endsWith('.ts') || p.endsWith('.tsx')) targets.push(p)
}
for (const app of ['docs','sheets','slides','pdf','markdown','html','shell']) {
  walk(join(ROOT, 'apps', app, 'src', 'renderer', 'i18n'))
  walk(join(ROOT, 'apps', app, 'src', 'main'))
  walk(join(ROOT, 'apps', app, 'src', 'renderer', 'strings.ts'))
}
walk(join(ROOT, 'packages', 'i18n', 'src'))
let files = 0, hits = 0
for (const f of targets) {
  let t; try { t = readFileSync(f, 'utf8') } catch { continue }
  const n = (t.match(/EasyOffice/g) || []).length
  if (!n) continue
  writeFileSync(f, t.replace(/EasyOffice/g, 'EasyOffice'), 'utf8')
  files++; hits += n
}
console.log(JSON.stringify({ files, hits }))
