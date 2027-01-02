const $ = (sel) => document.querySelector(sel)

function setText(sel, text) {
  const node = $(sel)
  if (node && text) node.textContent = text
}

function renderDownloads(meta) {
  const downloads = Array.isArray(meta.downloads) ? meta.downloads : []
  const list = $('#download-list')
  if (!list) return ''
  list.replaceChildren()
  list.classList.add('hidden')
  if (downloads.length === 0) return ''
  for (const entry of downloads) {
    if (!entry || typeof entry.url !== 'string' || !entry.url) continue
    const li = document.createElement('li')
    const name = document.createElement('span')
    name.className = 'download-name'
    name.textContent = entry.name || entry.url
    const link = document.createElement('a')
    link.href = entry.url
    link.textContent = entry.url
    link.target = '_blank'
    link.rel = 'noopener'
    li.append(name, link)
    list.append(li)
  }
  if (list.children.length > 0) list.classList.remove('hidden')
}

const GITHUB_REPO_URL = 'https://github.com/jjkllll/easyoffice'

// Client installers published on the GitHub Release of the current version.
// These are appended after the admin-configured (Baidu netdisk) downloads so
// every release asset stays one click away from the download section.
function githubDownloads(version) {
  const raw = typeof version === 'string' ? version.trim().replace(/^v/i, '') : ''
  if (!raw) return []
  const base = `${GITHUB_REPO_URL}/releases/download/${encodeURIComponent(`v${raw}`)}`
  return [
    { name: 'Windows 安装包（GitHub）', url: `${base}/${encodeURIComponent(`EasyOffice.Setup.${raw}.exe`)}` },
    { name: `GitHub Release v${raw}（全部文件与校验和）`, url: `${GITHUB_REPO_URL}/releases/tag/${encodeURIComponent(`v${raw}`)}` },
  ]
}

function autoplayUrl(embedUrl) {
  try {
    const url = new URL(embedUrl)
    url.searchParams.set('autoplay', '1')
    return url.toString()
  } catch {
    return embedUrl
  }
}

function renderVideos(meta) {
  const list = $('#video-list')
  const placeholder = $('#video-placeholder')
  if (!list) return
  const configured = Array.isArray(meta.videos)
    ? meta.videos.filter((v) => v && typeof v.embedUrl === 'string' && v.embedUrl)
    : []
  const legacy =
    configured.length === 0 &&
    meta.bilibili &&
    typeof meta.bilibili.embedUrl === 'string' &&
    meta.bilibili.embedUrl
      ? [
          {
            id: 'legacy',
            name: '使用简介视频',
            url: meta.bilibili.url,
            embedUrl: meta.bilibili.embedUrl,
          },
        ]
      : []
  const videos = configured.length > 0 ? configured : legacy
  list.replaceChildren()
  if (videos.length === 0) {
    placeholder?.classList.remove('hidden')
    list.classList.add('hidden')
    return
  }
  placeholder?.classList.add('hidden')
  for (const video of videos) {
    const item = document.createElement('article')
    item.className = 'video-item'
    const preview = document.createElement('button')
    preview.type = 'button'
    preview.className = 'video-preview'
    preview.setAttribute('aria-label', `播放视频：${video.name || '视频'}`)
    const play = document.createElement('span')
    play.className = 'play-mark'
    play.setAttribute('aria-hidden', 'true')
    play.textContent = '▶'
    const name = document.createElement('p')
    name.className = 'video-name'
    name.textContent = video.name || '视频'
    const hint = document.createElement('span')
    hint.className = 'video-preview-hint'
    hint.textContent = '点击播放'
    preview.append(play, name, hint)
    preview.addEventListener('click', () => {
      const embed = document.createElement('div')
      embed.className = 'video-embed'
      const iframe = document.createElement('iframe')
      iframe.src = autoplayUrl(video.embedUrl)
      iframe.title = video.name || '视频'
      iframe.allowFullscreen = true
      iframe.setAttribute('allowfullscreen', '')
      iframe.setAttribute('frameborder', '0')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      embed.append(iframe)
      item.replaceChildren(embed)
    })
    item.append(preview)
    list.append(item)
  }
  list.classList.remove('hidden')
}

async function loadMeta() {
  let meta
  try {
    const res = await fetch('/api/site/meta')
    if (!res.ok) return
    meta = await res.json()
  } catch {
    return
  }
  if (!meta) return

  setText('#brand-name', meta.name)
  setText('#hero-title', meta.name)
  if (meta.description) setText('#hero-desc', meta.description)

  const versionEl = $('#site-version')
  const versionLabelEl = $('#version-label')
  const versionNumber = meta.version ? `v${meta.version}` : ''
  const fillVersion = (template) => template.split('{version}').join(versionNumber)
  const rawLabel =
    typeof meta.versionLabel === 'string' && meta.versionLabel.trim()
      ? meta.versionLabel.trim()
      : '当前版本\nv{version}'
  const labelLines = rawLabel
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (versionLabelEl) versionLabelEl.textContent = fillVersion(labelLines[0] || '当前版本')
  if (versionEl) {
    const numberTemplate = labelLines.length > 1 ? labelLines[1] : 'v{version}'
    const numberText = fillVersion(numberTemplate).trim()
    versionEl.textContent = numberText || '即将发布'
  }
  const versionNoteEl = $('#version-note')
  if (versionNoteEl) {
    const note =
      typeof meta.versionNote === 'string'
        ? meta.versionNote
        : '登录或注册账号后可在应用内使用云端服务；桌面端也可完全离线使用本地文件。'
    versionNoteEl.textContent = note
    versionNoteEl.classList.toggle('hidden', !note.trim())
  }

  // Show the admin-configured netdisk links plus the GitHub Release clients;
  // the top buttons stay as in-page anchors to #version instead of linking to
  // the site-hosted direct download page.
  const adminDownloads = Array.isArray(meta.downloads) ? meta.downloads : []
  renderDownloads({ downloads: [...adminDownloads, ...githubDownloads(meta.version)] })

  renderVideos(meta)
}

loadMeta()
