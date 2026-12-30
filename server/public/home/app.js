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
  return downloads[0] && typeof downloads[0].url === 'string' ? downloads[0].url : ''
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
    return
  }
  placeholder?.classList.add('hidden')
  const fragment = document.createDocumentFragment()
  for (const video of videos) {
    const item = document.createElement('article')
    item.className = 'video-item'
    const title = document.createElement('h3')
    title.className = 'video-name'
    title.textContent = video.name || '视频'
    const embed = document.createElement('div')
    embed.className = 'video-embed'
    const iframe = document.createElement('iframe')
    iframe.src = video.embedUrl
    iframe.title = video.name || '视频'
    iframe.allowFullscreen = true
    iframe.setAttribute('allowfullscreen', '')
    iframe.setAttribute('frameborder', '0')
    iframe.setAttribute('referrerpolicy', 'no-referrer')
    embed.append(iframe)
    item.append(title, embed)
    fragment.append(item)
  }
  list.append(fragment)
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
  if (versionEl) versionEl.textContent = meta.version ? `v${meta.version}` : '即将发布'

  const firstDownload = renderDownloads(meta)
  const downloadTarget = meta.downloadUrl || firstDownload
  if (downloadTarget) {
    for (const sel of ['#download-btn', '#nav-download', '#hero-download']) {
      const node = $(sel)
      if (!node) continue
      node.href = downloadTarget
      node.target = '_blank'
      node.rel = 'noopener'
    }
  }

  renderVideos(meta)
}

loadMeta()
