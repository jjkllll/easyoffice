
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
  // only identifiers: a brand word in prose is a standalone token, an identifier
  // glues it to letters on at least one side (CJK prose is not \w, so it is safe)
  const before = t
  t = t.replace(/([A-Za-z])EasyOffice/g, '$1Genspark').replace(/EasyOffice([A-Za-z])/g, 'Genspark$1')
  if (t !== before) { writeFileSync(f, t, 'utf8'); files++; hits += 1 }
}
console.log(JSON.stringify({ files }))
