#!/usr/bin/env node
/**
 * M0 benchmark for the knowledge-base embedding stack (llama.cpp embeddings).
 *
 * Spawns the bundled llama-server with an embedding GGUF (or uses --url for an
 * already-running OpenAI-compatible server), checks the vector shape/norm, then
 * measures retrieval cosines and near-duplicate document similarity on a small
 * mixed Chinese/English fixture. The printed numbers calibrate `minScore` and the
 * near-duplicate auto-merge thresholds (see docs/lan-knowledge-base-architecture.md).
 *
 *   node tools/kb-embedding-bench.mjs --model <gguf>
 *   node tools/kb-embedding-bench.mjs --url http://127.0.0.1:18402 --api-key k
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const argOf = (name, fallback = '') => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const server = resolve(argOf('--server', join(root, 'apps', 'shell', 'build', 'llama', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')))
const model = argOf('--model') ? resolve(argOf('--model')) : ''
const externalUrl = argOf('--url').replace(/\/+$/, '')
const apiKey = argOf('--api-key', externalUrl ? '' : 'kb-bench-key')
const port = Number(argOf('--port', '18406'))
const threads = argOf('--threads', '4')
const gpuLayers = argOf('--ngl', '0')
const pooling = argOf('--pooling', 'last')
const queryPrefix = 'Instruct: Given a query, retrieve relevant passages that answer the query\nQuery: '

if (!externalUrl && !existsSync(server)) {
  console.error(`kb-embedding-bench: llama-server not found at ${server}`)
  process.exit(1)
}
if (!externalUrl && (!model || !existsSync(model))) {
  console.error('kb-embedding-bench: pass --model <existing .gguf> or --url <server>')
  process.exit(1)
}

const fixture = {
  docs: [
    ['lease', '租赁合同：租赁期限自2025年3月1日起至2028年2月28日止。月租金为人民币壹拾贰万元整，押金为两个月租金。承租方应于每月5日前支付当月租金。未按期支付超过15日，出租方有权解除合同并没收押金。承租方为北京星河科技有限公司。'],
    ['purchase', '采购合同：甲方向乙方采购GPU服务器两台，总价人民币肆拾捌万元，交付期限为合同签署后30日内，验收合格后15个工作日内付清。逾期交付按每日千分之一支付违约金。'],
    ['handbook', '员工手册：工作时间周一至周五9:00至18:00，午休12:00至13:00。连续迟到三次扣发当月全勤奖。年假按工龄计算，每满一年增加一天，最多15天。'],
    ['pdf-export', '技术文档：PDF 导出任务在独立 worker 中排队执行，单页渲染超时 30 秒时自动重试两次。字体子集化失败会回退到系统字体，并记录 warning 日志。'],
    ['theme', '主题规范：界面主题通过 html 的 data-theme 属性切换，所有界面控件颜色必须引用语义 token，文档内容与导出结果在明暗主题下保持一致。'],
    ['meeting', '项目周会纪要：本周完成知识库检索联调，下周计划上线局域网节点发现。风险：Windows 防火墙可能拦截 UDP 组播，需要引导用户放行。'],
    ['reimburse', '差旅报销制度：住宿标准为一线城市每晚 600 元，其他城市每晚 400 元。超过标准部分由个人承担，报销需在出差结束后 10 个工作日内提交发票。'],
    ['device', '设备清单：会议室投影仪型号 XG-550，资产编号 A-1024，保修期至 2027 年 6 月 30 日。报修请联系行政部。'],
    ['remote-v1', '远程办公管理办法（2025版）：员工每周可申请两天远程办公，需提前一天在系统提交申请。远程办公期间应保持通讯畅通，按时参加线上会议。'],
    ['remote-v2', '远程办公管理办法（2026修订版）：员工每周可申请两天远程办公，需提前一天在系统提交申请；连续远程办公超过三天需部门负责人审批。远程办公期间应保持通讯畅通，按时参加线上会议。'],
    ['lease-template', '租赁合同模板：租赁期限自2026年7月1日起至2029年6月30日止。月租金为人民币叁万伍仟元整，押金为两个月租金。承租方应于每月10日前支付当月租金。未按期支付超过10日，出租方有权解除合同并没收押金。承租方为深圳蓝海软件有限公司。'],
    ['invoice-a', '增值税电子普通发票：购买方北京星河科技有限公司，销售方上海云帆服务器有限公司，货物名称 GPU服务器，数量2台，金额450000元，税额58500元，开票日期2025年8月12日。'],
    ['invoice-b', '增值税电子普通发票：购买方深圳蓝海软件有限公司，销售方广州恒通办公设备有限公司，货物名称 激光打印机，数量12台，金额86000元，税额11180元，开票日期2026年1月9日。'],
  ],
  queries: [
    ['租约大概什么时候到期？', 'lease'],
    ['服务器采购什么时候交货，逾期怎么算？', 'purchase'],
    ['上班迟到会有什么影响', 'handbook'],
    ['PDF 导出卡住了会怎么处理', 'pdf-export'],
    ['怎么切换深色模式', 'theme'],
    ['上周开会提到的风险是什么', 'meeting'],
    ['出差住酒店一晚最多报销多少', 'reimburse'],
    ['投影仪坏了找谁修', 'device'],
    ['How long can employees work remotely each week?', 'remote-v2'],
    ['What happens if a lease payment is late?', 'lease'],
    ['量子计算机的工作原理是什么', null],
  ],
  pairs: [
    ['remote-v1', 'remote-v2', 'positive: revised version'],
    ['lease', 'lease-template', 'negative: same template, different party/amount/date'],
    ['invoice-a', 'invoice-b', 'negative: same invoice template, different goods/amount/date'],
  ],
}

function chunk(text, size = 700, overlap = 120) {
  if (text.length <= size) return [text]
  const out = []
  for (let start = 0; start < text.length; start += size - overlap) {
    out.push(text.slice(start, start + size))
    if (start + size >= text.length) break
  }
  return out
}

const WAIT_MS = 120_000
let child = null
let baseUrl = externalUrl

async function startServer() {
  if (baseUrl) return
  baseUrl = `http://127.0.0.1:${port}`
  const cli = [
    '-m', model, '--host', '127.0.0.1', '--port', String(port), '--api-key', apiKey,
    '--embedding', '--pooling', pooling, '--embd-normalize', '2',
    '-c', '4096', '-t', String(threads), '-ngl', String(gpuLayers), '--no-warmup',
  ]
  child = spawn(server, cli, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stderr.on('data', (chunk) => { log += chunk.toString() })
  child.on('error', (error) => { log += String(error) })
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`llama-server exited (${child.exitCode}): ${log.slice(-1200)}`)
    try {
      const res = await fetch(`${baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(1500) })
      if (res.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`llama-server did not become ready in ${WAIT_MS}ms: ${log.slice(-1200)}`)
}

function stopServer() {
  if (child && child.exitCode === null) {
    try { child.kill() } catch {}
  }
}
process.on('exit', stopServer)
process.on('SIGINT', () => { stopServer(); process.exit(130) })

let modelId = argOf('--model-id', 'qwen3-embedding-0.6b-q8')
async function embed(inputs, kind) {
  const texts = kind === 'query' ? inputs.map((t) => queryPrefix + t) : inputs
  const startedAt = Date.now()
  const res = await fetch(`${baseUrl}/v1/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model: modelId, input: texts }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`embedding request failed: HTTP ${res.status}`)
  const body = await res.json()
  const rows = [...(body.data ?? [])].sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
  const vectors = rows.map((row) => Float32Array.from(row.embedding.map(Number)))
  return { vectors, ms: Date.now() - startedAt }
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0
}
function docSim(A, B) {
  const ab = A.map((a) => Math.max(...B.map((b) => cosine(a, b))))
  const ba = B.map((b) => Math.max(...A.map((a) => cosine(a, b))))
  const mean = (xs) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length)
  return { sim: 0.5 * (mean(ab) + mean(ba)), coverAB: ab.filter((x) => x >= 0.9).length / Math.max(1, A.length), coverBA: ba.filter((x) => x >= 0.9).length / Math.max(1, B.length) }
}
function lexSim(a, b) {
  const shingles = (text) => {
    const s = text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    const set = new Set()
    for (let i = 0; i + 5 <= s.length; i++) set.add(s.slice(i, i + 5))
    return set
  }
  const A = shingles(a), B = shingles(b)
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return inter / Math.max(1, new Set([...A, ...B]).size)
}

async function main() {
  const t0 = Date.now()
  await startServer()
  const readyMs = Date.now() - t0
  const probe = await embed(['知识库检索测试'], 'doc')
  const dims = probe.vectors[0].length
  const norms = []
  for (let i = 0; i < probe.vectors.length; i++) {
    let s = 0
    for (const x of probe.vectors[i]) s += x * x
    norms.push(Math.sqrt(s))
  }
  const chunked = fixture.docs.map(([, text]) => chunk(text))
  const flatChunks = chunked.flat()
  const chunkEmbedStarted = Date.now()
  const chunkVectors = (await embed(flatChunks, 'doc')).vectors
  const chunkEmbedMs = Date.now() - chunkEmbedStarted
  const chunkMap = new Map()
  let cursor = 0
  fixture.docs.forEach(([id], i) => {
    chunkMap.set(id, chunkVectors.slice(cursor, cursor + chunked[i].length))
    cursor += chunked[i].length
  })
  const docIndex = new Map(fixture.docs.map(([id], i) => [id, i]))
  const qTexts = fixture.queries.map(([q]) => q)
  const withPrefix = await embed(qTexts, 'query')
  const queryVectors = withPrefix.vectors
  const hitTotals = { top1: 0, top3: 0, positive: 0, negative: 0, posSims: [], negSims: [] }
  const perQuery = []
  fixture.queries.forEach(([q, expected], qi) => {
    const scores = fixture.docs
      .map(([id]) => ({ id, score: Math.max(...chunkMap.get(id).map((vec) => cosine(queryVectors[qi], vec))) }))
      .sort((a, b) => b.score - a.score)
    const rank = expected ? scores.findIndex((s) => s.id === expected) + 1 : null
    perQuery.push({ q, expected, top1: scores[0].id, top1Score: Number(scores[0].score.toFixed(4)), rank, expectedScore: expected ? Number(scores.find((s) => s.id === expected).score.toFixed(4)) : null })
    if (expected) {
      hitTotals.positive++
      if (rank === 1) hitTotals.top1++
      if (rank && rank <= 3) hitTotals.top3++
      hitTotals.posSims.push(scores.find((s) => s.id === expected).score)
    } else {
      hitTotals.negative++
      hitTotals.negSims.push(scores[0].score)
    }
  })
  // store doc vectors and query vectors for JSON output reuse
  const pairsOut = []
  for (const [a, b, label] of fixture.pairs) {
    const A = chunkMap.get(a), B = chunkMap.get(b)
    const sim = docSim(A, B)
    pairsOut.push({ a, b, label, docSim: Number(sim.sim.toFixed(4)), coverAB: Number(sim.coverAB.toFixed(2)), coverBA: Number(sim.coverBA.toFixed(2)), lexSim: Number(lexSim(fixture.docs[docIndex.get(a)][1], fixture.docs[docIndex.get(b)][1]).toFixed(4)) })
  }
  const avg = (xs) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0
  const max = (xs) => xs.length ? Math.max(...xs) : 0
  const recommendedMinScore = Math.min(...hitTotals.posSims) > max(hitTotals.negSims) ? Number(((Math.min(...hitTotals.posSims) + max(hitTotals.negSims)) / 2).toFixed(3)) : null
  const output = {
    runtime: { server: externalUrl ? 'external' : server, llamaVersion: argOf('--runtime-version', 'b13171'), pooling, readyMs, probeDims: dims, probeNorm: Number(norms[0].toFixed(4)) },
    model: { id: modelId, file: model, queryPrefix },
    latencyMs: { queriesMs: withPrefix.ms, queryCount: qTexts.length, chunksMs: chunkEmbedMs, chunkCount: flatChunks.length },
    retrieval: { top1: `${hitTotals.top1}/${hitTotals.positive}`, top3: `${hitTotals.top3}/${hitTotals.positive}`, positiveMin: Number(Math.min(...hitTotals.posSims).toFixed(4)), positiveAvg: Number(avg(hitTotals.posSims).toFixed(4)), negativeMax: Number(max(hitTotals.negSims).toFixed(4)), recommendedMinScore },
    perQuery,
    nearDuplicatePairs: pairsOut,
  }
  console.log(JSON.stringify(output, null, 2))
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(stopServer)