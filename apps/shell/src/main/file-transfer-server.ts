import { randomBytes } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'

/**
 * LAN file-transfer HTTP server: the desktop panel owns the session and a
 * phone/other browser opens the page served under /t/<token>. Files shared
 * from the desktop are served only by id from the outbox map; uploads are
 * streamed into receiveDir under a sanitized file name. No dependency on
 * Electron so the protocol can be tested in plain Node.
 */

export type TransferOutboxEntry = {
  id: string
  name: string
  size: number
  addedAt: number
  downloadCount: number
  downloadedAt?: number
}

export type TransferReceivedEntry = {
  id: string
  name: string
  size: number
  savedPath: string
  receivedAt: number
}

export type TransferServerOptions = {
  receiveDir: string
  deviceName?: string
  /** fixed token / port / bind host are for tests; production draws its own */
  token?: string
  port?: number
  host?: string
}

export type TransferServer = {
  token: string
  port: number
  urls: string[]
  receiveDir: string
  deviceName: string
  /** add local files to the phone-visible list; returns how many were added */
  addFiles(paths: string[]): number
  removeOutbox(id: string): boolean
  outbox(): TransferOutboxEntry[]
  received(): TransferReceivedEntry[]
  close(): Promise<void>
}

type OutboxRecord = TransferOutboxEntry & { path: string }

const MAX_RECEIVED = 100
const MAX_NAME_BYTES = 180

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** Make an arbitrary client-supplied name safe to use as one path segment. */
export function sanitizeFileName(raw: string): string {
  let name = String(raw ?? '')
  // drop any directory part, whichever separator the client used
  name = name.split(/[\\/]/).pop() ?? ''
  // control chars and characters Windows refuses in a file name
  let cleaned = ''
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0
    cleaned += code < 0x20 || code === 0x7f || '<>:"|?*'.includes(ch) ? '_' : ch
  }
  name = cleaned
  // trailing dots/spaces are illegal on Windows and confusing elsewhere
  name = name.replace(/[. ]+$/g, '').trim()
  if (!name || name === '.' || name === '..') return 'file'
  const dot = name.lastIndexOf('.')
  let stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  if (WINDOWS_RESERVED.test(stem)) stem = '_' + stem
  while (Buffer.byteLength(stem + ext, 'utf8') > MAX_NAME_BYTES) {
    if (stem.length > 1) stem = stem.slice(0, -1)
    else if (ext.length > 4) {
      // keep extension short rather than cutting into the stem forever
      return stem + ext.slice(0, 3)
    } else break
  }
  return stem + ext
}

/** Pick a free file name in dir (report.pdf -> report (1).pdf). */
export function uniquePath(dir: string, name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : ''
  const stem = dot > 0 ? name.slice(0, dot) : name
  let candidate = join(dir, name)
  for (let i = 1; existsSync(candidate); i++) {
    candidate = join(dir, stem + ' (' + i + ')' + ext)
  }
  return candidate
}

/** IPv4 LAN addresses to offer to phones, private ranges first. */
export function lanIpv4Addresses(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const virtual =
    /(vethernet|vmware|virtualbox|vbox|wsl|hyper-v|docker|loopback|tailscale|zerotier|utun|bridge|tun|tap|npcap)/i
  const seen = new Set<string>()
  const scored: Array<{ address: string; score: number }> = []
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      const family = String(info.family)
      if (family !== 'IPv4' && family !== '4') continue
      if (info.internal) continue
      if (!info.address || info.address.startsWith('169.254.')) continue
      if (seen.has(info.address)) continue
      seen.add(info.address)
      const score = (isPrivateIpv4(info.address) ? 0 : 10) + (virtual.test(name) ? 5 : 0)
      scored.push({ address: info.address, score })
    }
  }
  return scored.sort((a, b) => a.score - b.score).map((entry) => entry.address)
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false
  }
  return (
    parts[0] === 10 ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31)
  )
}

export function buildTransferUrls(
  port: number,
  token: string,
  ifaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): string[] {
  return lanIpv4Addresses(ifaces).map((ip) => 'http://' + ip + ':' + port + '/t/' + token)
}

function attachmentDisposition(name: string): string {
  // header values must stay latin1; keep an ASCII fallback plus RFC 5987 name
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return 'attachment; filename="' + fallback + "\"; filename*=UTF-8''" + encodeURIComponent(name)
}

function sendText(res: ServerResponse, status: number, text: string): void {
  const body = Buffer.from(text, 'utf8')
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
  })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  })
  res.end(body)
}

function sendPage(res: ServerResponse): void {
  const body = Buffer.from(PHONE_PAGE_HTML, 'utf8')
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Content-Security-Policy':
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
  })
  res.end(body)
}

type RangeResult =
  { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'unsatisfiable' }

export function parseRange(header: string | undefined, size: number): RangeResult {
  if (!header || size <= 0) return { kind: 'full' }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return { kind: 'full' }
  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''
  if (rawStart === '' && rawEnd === '') return { kind: 'full' }
  let start: number
  let end: number
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return { kind: 'full' }
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { kind: 'full' }
    if (start >= size || end < start) return { kind: 'unsatisfiable' }
    end = Math.min(end, size - 1)
  }
  return { kind: 'partial', start, end }
}

function serveDownload(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  name: string,
  onServed: () => void,
): void {
  let size: number
  try {
    const info = statSync(filePath)
    if (!info.isFile()) throw new Error('not a file')
    size = info.size
  } catch {
    sendText(res, 404, 'file unavailable')
    return
  }
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': attachmentDisposition(name),
    'Accept-Ranges': 'bytes',
  }
  const range = parseRange(req.headers.range, size)
  if (range.kind === 'unsatisfiable') {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size })
    res.end()
    return
  }
  let status = 200
  let start = 0
  let end = size - 1
  if (range.kind === 'partial') {
    status = 206
    start = range.start
    end = range.end
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  headers['Content-Length'] = size === 0 ? 0 : end - start + 1
  res.writeHead(status, headers)
  onServed()
  if (req.method === 'HEAD' || size === 0) {
    res.end()
    return
  }
  const stream = createReadStream(filePath, { start, end })
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500)
    if (!res.writableEnded) res.end()
  })
  stream.pipe(res)
}

export async function createTransferServer(
  options: TransferServerOptions,
): Promise<TransferServer> {
  const receiveDir = resolve(options.receiveDir)
  mkdirSync(receiveDir, { recursive: true })
  const deviceName = options.deviceName?.trim() || 'EasyOffice'
  const token = options.token ?? randomBytes(16).toString('hex')
  const basePath = '/t/' + token
  const outboxMap = new Map<string, OutboxRecord>()
  const receivedList: TransferReceivedEntry[] = []

  const outbox = (): TransferOutboxEntry[] =>
    Array.from(outboxMap.values(), (item) => ({
      id: item.id,
      name: item.name,
      size: item.size,
      addedAt: item.addedAt,
      downloadCount: item.downloadCount,
      ...(item.downloadedAt !== undefined ? { downloadedAt: item.downloadedAt } : {}),
    }))

  async function handleUpload(req: IncomingMessage, url: URL, res: ServerResponse): Promise<void> {
    const name = sanitizeFileName(url.searchParams.get('name') ?? '')
    const tempPath = join(receiveDir, '.upload-' + randomBytes(8).toString('hex') + '.part')
    try {
      await pipeline(req, createWriteStream(tempPath))
      const savedPath = uniquePath(receiveDir, name)
      renameSync(tempPath, savedPath)
      const size = statSync(savedPath).size
      const entry: TransferReceivedEntry = {
        id: randomBytes(8).toString('hex'),
        name: basename(savedPath),
        size,
        savedPath,
        receivedAt: Date.now(),
      }
      receivedList.unshift(entry)
      if (receivedList.length > MAX_RECEIVED) receivedList.length = MAX_RECEIVED
      sendJson(res, 200, { ok: true, file: { id: entry.id, name: entry.name, size: entry.size } })
    } catch {
      try {
        unlinkSync(tempPath)
      } catch {
        // nothing to clean up
      }
      if (!res.headersSent) sendText(res, 500, 'upload failed')
      else if (!res.writableEnded) res.end()
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      sendText(res, 400, 'bad request')
      return
    }
    const pathname = url.pathname
    if (
      pathname !== basePath &&
      pathname !== basePath + '/' &&
      !pathname.startsWith(basePath + '/')
    ) {
      sendText(res, 404, 'not found')
      return
    }
    const sub = pathname.slice(basePath.length)
    const method = req.method ?? 'GET'

    if ((sub === '' || sub === '/') && (method === 'GET' || method === 'HEAD')) {
      sendPage(res)
      return
    }
    if (sub === '/state' && method === 'GET') {
      sendJson(res, 200, {
        deviceName,
        files: outbox().map((item) => ({
          id: item.id,
          name: item.name,
          size: item.size,
          url: basePath + '/file/' + encodeURIComponent(item.id),
        })),
      })
      return
    }
    if (sub.startsWith('/file/') && (method === 'GET' || method === 'HEAD')) {
      let id: string
      try {
        id = decodeURIComponent(sub.slice('/file/'.length))
      } catch {
        sendText(res, 400, 'bad id')
        return
      }
      const record = outboxMap.get(id)
      if (!record) {
        sendText(res, 404, 'not shared')
        return
      }
      serveDownload(req, res, record.path, record.name, () => {
        record.downloadCount += 1
        record.downloadedAt = Date.now()
      })
      return
    }
    if (sub === '/upload' && method === 'POST') {
      await handleUpload(req, url, res)
      return
    }
    sendText(res, 404, 'not found')
  }

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) sendText(res, 500, 'server error')
      else if (!res.writableEnded) res.end()
    })
  })

  const host = options.host ?? '0.0.0.0'
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(options.port ?? 0, host, () => {
      server.removeListener('error', rejectListen)
      server.on('error', () => undefined)
      resolveListen()
    })
  })
  const port = (server.address() as AddressInfo).port
  const urls = buildTransferUrls(port, token)

  return {
    token,
    port,
    urls,
    receiveDir,
    deviceName,
    addFiles(paths: string[]): number {
      let added = 0
      for (const raw of paths) {
        if (typeof raw !== 'string' || !raw.trim()) continue
        const absolute = resolve(raw)
        let size: number
        try {
          const info = statSync(absolute)
          if (!info.isFile()) continue
          size = info.size
        } catch {
          continue
        }
        let duplicate = false
        for (const existing of outboxMap.values()) {
          if (existing.path === absolute) {
            duplicate = true
            break
          }
        }
        if (duplicate) continue
        const record: OutboxRecord = {
          id: randomBytes(8).toString('hex'),
          name: basename(absolute),
          size,
          addedAt: Date.now(),
          downloadCount: 0,
          path: absolute,
        }
        outboxMap.set(record.id, record)
        added += 1
      }
      return added
    },
    removeOutbox(id: string): boolean {
      return outboxMap.delete(id)
    },
    outbox,
    received(): TransferReceivedEntry[] {
      return receivedList.map((entry) => ({ ...entry }))
    },
    close(): Promise<void> {
      server.closeAllConnections?.()
      return new Promise((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

// Page shown in the phone browser. Kept self-contained (inline styles/script)
// so the only request the page makes is the state poll and file transfer.
const PHONE_PAGE_HTML = `
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>EasyOffice 文件传输</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f4f6f9; color: #1c1f24; }
main { max-width: 480px; margin: 0 auto; padding: 20px 16px 40px; display: flex; flex-direction: column; gap: 14px; }
header { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 6px 2px; }
h1 { font-size: 18px; margin: 0; }
.sub { color: #68707c; font-size: 12px; margin-top: 3px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #1f9d55; display: inline-block; margin-right: 5px; vertical-align: middle; }
.dot.off { background: #d64545; }
.card { background: #fff; border: 1px solid #e3e7ee; border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.card h2 { font-size: 14px; margin: 0; color: #3a414c; font-weight: 600; }
.send-btn { display: block; text-align: center; background: #0f7fff; color: #fff; border-radius: 10px; padding: 12px; font-size: 15px; font-weight: 600; cursor: pointer; }
.send-btn input { display: none; }
.hint { color: #68707c; font-size: 12px; line-height: 1.5; margin: 0; }
.file { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px; border: 1px solid #e3e7ee; border-radius: 10px; margin-top: 8px; }
.file:first-child { margin-top: 0; }
.file-info { min-width: 0; }
.file-name { font-size: 14px; overflow-wrap: anywhere; }
.file-meta { font-size: 12px; color: #68707c; margin-top: 2px; }
.save { flex-shrink: 0; text-decoration: none; background: #eaf0fd; color: #0f7fff; border-radius: 8px; padding: 8px 12px; font-size: 13px; font-weight: 600; }
.empty { color: #9aa1ab; font-size: 13px; text-align: center; padding: 10px 0; margin: 0; }
.upload-row { padding: 10px; border: 1px solid #e3e7ee; border-radius: 10px; margin-top: 8px; }
.upload-row:first-child { margin-top: 0; }
.upload-name { font-size: 13px; overflow-wrap: anywhere; }
.track { height: 5px; border-radius: 99px; background: #e9edf3; overflow: hidden; margin-top: 6px; }
.bar { height: 100%; background: #0f7fff; width: 0; }
.up-meta { font-size: 12px; color: #68707c; margin-top: 4px; }
.up-meta.error { color: #d64545; }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1 id="title">文件传输</h1>
      <div class="sub"><span class="dot" id="dot"></span><span id="status">正在连接…</span></div>
    </div>
  </header>
  <section class="card">
    <h2>发送到电脑</h2>
    <label class="send-btn">选择文件发送<input id="picker" type="file" multiple></label>
    <p class="hint">选完文件即开始上传，文件会保存到电脑的 EasyOffice Transfer 文件夹。</p>
    <div id="uploads"></div>
  </section>
  <section class="card">
    <h2>电脑发来的文件</h2>
    <div id="incoming"></div>
    <p class="hint" id="incoming-hint">电脑把文件拖进传输窗口后，会出现在这里；点「保存」即可下载。</p>
  </section>
</main>
<script>
(function () {
  var base = location.pathname;
  while (base.length > 1 && base.charAt(base.length - 1) === '/') base = base.slice(0, -1);
  var pollTimer = null;
  var connected = false;
  var filesKey = '';
  var titleEl = document.getElementById('title');
  var statusEl = document.getElementById('status');
  var dotEl = document.getElementById('dot');
  var incomingEl = document.getElementById('incoming');
  var hintEl = document.getElementById('incoming-hint');
  var uploadsEl = document.getElementById('uploads');
  var picker = document.getElementById('picker');

  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function setStatus(ok, text) {
    connected = ok;
    statusEl.textContent = text;
    dotEl.className = ok ? 'dot' : 'dot off';
  }

  function renderFiles(files) {
    incomingEl.textContent = '';
    hintEl.style.display = files.length ? 'none' : 'block';
    files.forEach(function (file) {
      var row = document.createElement('div');
      row.className = 'file';
      var info = document.createElement('div');
      info.className = 'file-info';
      var name = document.createElement('div');
      name.className = 'file-name';
      name.textContent = file.name;
      var meta = document.createElement('div');
      meta.className = 'file-meta';
      meta.textContent = formatBytes(file.size);
      info.appendChild(name);
      info.appendChild(meta);
      var link = document.createElement('a');
      link.className = 'save';
      link.textContent = '保存';
      link.href = base + '/file/' + encodeURIComponent(file.id);
      link.setAttribute('download', file.name);
      row.appendChild(info);
      row.appendChild(link);
      incomingEl.appendChild(row);
    });
  }

  function refreshState() {
    fetch(base + '/state', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        titleEl.textContent = data.deviceName || '文件传输';
        setStatus(true, '已连接到 ' + (data.deviceName || '电脑'));
        var files = Array.isArray(data.files) ? data.files : [];
        var key = files.map(function (f) { return f.id + ':' + f.name + ':' + f.size; }).join('|');
        if (key !== filesKey) {
          filesKey = key;
          renderFiles(files);
        }
      })
      .catch(function () {
        setStatus(false, '连接已断开，请确认电脑端传输窗口仍开着');
      })
      .then(function () {
        pollTimer = setTimeout(refreshState, 1500);
      });
  }

  function uploadOne(file) {
    return new Promise(function (resolve) {
      var row = document.createElement('div');
      row.className = 'upload-row';
      var name = document.createElement('div');
      name.className = 'upload-name';
      name.textContent = file.name;
      var track = document.createElement('div');
      track.className = 'track';
      var bar = document.createElement('div');
      bar.className = 'bar';
      track.appendChild(bar);
      var meta = document.createElement('div');
      meta.className = 'up-meta';
      meta.textContent = '准备上传…';
      row.appendChild(name);
      row.appendChild(track);
      row.appendChild(meta);
      uploadsEl.appendChild(row);

      var xhr = new XMLHttpRequest();
      xhr.open('POST', base + '/upload?name=' + encodeURIComponent(file.name));
      xhr.upload.onprogress = function (ev) {
        if (!ev.lengthComputable) return;
        var pct = Math.round((ev.loaded / ev.total) * 100);
        bar.style.width = pct + '%';
        meta.textContent = pct + '% · ' + formatBytes(ev.loaded) + ' / ' + formatBytes(ev.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          bar.style.width = '100%';
          meta.textContent = '已发送到电脑';
          resolve();
        } else {
          meta.className = 'up-meta error';
          meta.textContent = '上传失败（HTTP ' + xhr.status + '）';
          resolve();
        }
      };
      xhr.onerror = function () {
        meta.className = 'up-meta error';
        meta.textContent = '上传失败：连接中断';
        resolve();
      };
      xhr.send(file);
    });
  }

  function uploadAll(fileList) {
    var files = Array.prototype.slice.call(fileList);
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () { return uploadOne(file); });
    });
    chain.then(function () { picker.value = ''; });
  }

  picker.addEventListener('change', function () {
    if (picker.files && picker.files.length) uploadAll(picker.files);
  });

  refreshState();
})();
</script>
</body>
</html>
`
