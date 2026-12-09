
import { readFileSync, writeFileSync } from 'node:fs'
const SRC = String.raw`D:\project\easyoffice3\reference\genoffice-main\apps\shell\src\renderer\src\strings.ts`
const DST = String.raw`D:\project\easyoffice3\apps\shell\src\renderer\src\strings.ts`
let t = readFileSync(SRC, 'utf8')
const before = t.split('\n').length
// same two passes the fork's rebrand applied
t = t.replace(/GenOffice/g, 'EasyOffice').replace(/genoffice/g, 'easyoffice')
t = t.replace(/Genspark/g, 'EasyOffice')
t = t.replace(/([A-Za-z])EasyOffice/g, '$1Genspark').replace(/EasyOffice([A-Za-z])/g, 'Genspark$1')
// BYOK copy: the old sign-in gate no longer describes what turns AI chat on
t = t.replace("askNeedsLogin: '登录 Genspark 后即可使用 AI 问答。'", "askNeedsLogin: '先在「设置 → AI」里配置模型，即可使用 AI 问答。'")
t = t.replace("askNeedsLogin: 'Sign in to Genspark to use AI chat.'", "askNeedsLogin: 'Set up a model in Settings → AI to use AI chat.'")
writeFileSync(DST, t, 'utf8')
console.log(JSON.stringify({ before, after: t.split('\n').length }))
