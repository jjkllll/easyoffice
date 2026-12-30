import { describe, expect, it, vi } from 'vitest'
import { fetchWebPage, htmlToReadableText } from '../src/main/home-web'

describe('web reader', () => {
  it('turns HTML into readable paragraphs and decodes entities', () => {
    const text = htmlToReadableText(
      '<html><head><title>Hidden title</title><style>p{color:red}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; welcome</p><ul><li>One</li><li>Two</li></ul></body></html>',
    )
    expect(text).toContain('Title')
    expect(text).toContain('Hello & welcome')
    expect(text).toContain('One')
    expect(text).toContain('Two')
    expect(text).not.toContain('alert(1)')
    expect(text).not.toContain('color:red')
    expect(text).not.toContain('Hidden title')
  })

  it('refuses non-http and private URLs', async () => {
    expect((await fetchWebPage('file:///etc/passwd')).ok).toBe(false)
    const privateUrl = await fetchWebPage('http://127.0.0.1/admin')
    expect(privateUrl.ok).toBe(false)
    expect(privateUrl.error).toMatch(/blocked/i)
  })

  it('fetches a public page through the mocked SSRF guard', async () => {
    const fetchImpl = vi.fn(async () => new Response('<h1>Hello</h1><p>World</p>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    const result = await fetchWebPage('https://93.184.216.34/page', 12000, { fetchImpl: fetchImpl as never })
    expect(result.ok).toBe(true)
    expect(result.text).toContain('Hello')
    expect(result.text).toContain('World')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('caps long pages and flags truncation', async () => {
    const long = `<p>${'word '.repeat(500)}</p>`
    const fetchImpl = vi.fn(async () => new Response(long, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    const result = await fetchWebPage('https://93.184.216.34/long', 1000, { fetchImpl: fetchImpl as never })
    expect(result.ok).toBe(true)
    expect(result.text!.length).toBe(1000)
    expect(result.truncated).toBe(true)
  })

  it('routes binary responses through the configured extractor with requirements', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    const fetchImpl = vi.fn(async () => new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }))
    const extractBinary = vi.fn(async () => ({ text: 'chart shows 42', note: 'image OCR' }))
    const result = await fetchWebPage('https://93.184.216.34/chart.png', 2000, {
      fetchImpl: fetchImpl as never,
      requirements: 'read the chart value',
      extractBinary,
    })
    expect(result.ok).toBe(true)
    expect(result.kind).toBe('binary')
    expect(result.text).toBe('chart shows 42')
    expect(result.note).toBe('image OCR')
    expect(extractBinary).toHaveBeenCalledWith(
      expect.objectContaining({
        mime: 'image/png',
        url: 'https://93.184.216.34/chart.png',
        requirements: 'read the chart value',
        maxChars: 2000,
      }),
    )
    const failed = await fetchWebPage('https://93.184.216.34/chart.png', 2000, {
      fetchImpl: fetchImpl as never,
      extractBinary: async () => ({ error: 'cannot read image' }),
    })
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('cannot read image')
  })

  it('reports HTTP and content-type failures', async () => {
    const notFound = vi.fn(async () => new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } }))
    const r1 = await fetchWebPage('https://93.184.216.34/missing', 12000, { fetchImpl: notFound as never })
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('404')
    const image = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }))
    const r2 = await fetchWebPage('https://93.184.216.34/pic', 12000, { fetchImpl: image as never })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('binary content')
  })
})