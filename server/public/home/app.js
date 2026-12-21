const $ = (sel) => document.querySelector(sel)

function setText(sel, text) {
  const node = $(sel)
  if (node && text) node.textContent = text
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

  if (meta.downloadUrl) {
    for (const sel of ['#download-btn', '#nav-download', '#hero-download']) {
      const node = $(sel)
      if (!node) continue
      node.href = meta.downloadUrl
      node.target = '_blank'
      node.rel = 'noopener'
    }
  }

  const bilibili = meta.bilibili || {}
  if (bilibili.embedUrl) {
    const embed = $('#video-embed')
    const placeholder = $('#video-placeholder')
    const iframe = document.createElement('iframe')
    iframe.src = bilibili.embedUrl
    iframe.title = `${meta.name || 'EasyOffice'} 使用简介视频`
    iframe.allowFullscreen = true
    iframe.setAttribute('frameborder', '0')
    iframe.setAttribute('referrerpolicy', 'no-referrer')
    embed.append(iframe)
    embed.classList.remove('hidden')
    placeholder.classList.add('hidden')
  }
}

loadMeta()
