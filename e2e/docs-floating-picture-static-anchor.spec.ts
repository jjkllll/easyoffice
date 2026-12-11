/**
 * Word's rule for a floating picture: dragging its body moves the picture only.
 * The anchor stays on its paragraph, so the text under and around it does not
 * move at all.
 *
 * This used to fail: every pointer move re-picked the paragraph under the
 * picture and the drop re-inserted the picture's block just before it, so the
 * block (and the empty line it occupies) travelled through the document and the
 * text jumped by a line on each drop.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'
import { docxWith, para } from './docs-objects-fixture'

const EMU = 9525

function floatPicture(id: number, x: number, y: number, w: number, h: number): string {
  const emu = (px: number): number => px * EMU
  return (
    `<w:p><w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ` +
    `relativeHeight="${251659264 + id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/>` +
    `<wp:positionH relativeFrom="column"><wp:posOffset>${emu(x)}</wp:posOffset></wp:positionH>` +
    `<wp:positionV relativeFrom="paragraph"><wp:posOffset>${emu(y)}</wp:posOffset></wp:positionV>` +
    `<wp:extent cx="${emu(w)}" cy="${emu(h)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:wrapNone/><wp:docPr id="${id}" name="Picture ${id}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rIdImg"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`
  )
}

interface Layout {
  /** every body paragraph's top, in document order */
  textTops: number[]
  /** the picture's own box */
  pictureTop: number
  pictureLeft: number
  /** the anchor icon, if the editor draws one */
  anchorTop: number | null
}

const layout = (page: Page): Promise<Layout> =>
  page.evaluate(() => {
    const paras = Array.from(document.querySelectorAll('.doc-page p')) as HTMLElement[]
    const wrap = document.querySelector('.doc-page .doc-img-wrap') as HTMLElement | null
    const anchor = document.querySelector('.doc-page .doc-image-anchor-marker') as HTMLElement | null
    const rect = wrap?.getBoundingClientRect()
    return {
      textTops: paras.map((p) => Math.round(p.getBoundingClientRect().top)),
      pictureTop: Math.round(rect?.top ?? 0),
      pictureLeft: Math.round(rect?.left ?? 0),
      anchorTop: anchor ? Math.round(anchor.getBoundingClientRect().top) : null,
    }
  })

const press = (page: Page): Promise<{ x: number; y: number }> =>
  page.evaluate(() => {
    const target = (document.querySelector('.doc-page .doc-img-wrap .doc-protected-img') ??
      document.querySelector('.doc-page .doc-img-wrap')) as HTMLElement
    const r = target.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    target.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1 }),
    )
    return { x, y }
  })

const moveTo = (page: Page, x: number, y: number): Promise<void> =>
  page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }))
    },
    { x, y },
  )

const release = (page: Page, x: number, y: number): Promise<void> =>
  page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }))
    },
    { x, y },
  )

test('dragging a floating picture moves it without moving the text', async () => {
  test.setTimeout(180_000)

  const docx = await docxWith(
    para('First paragraph of text.') +
      para('Second paragraph, the one the picture is anchored to.') +
      floatPicture(101, 200, 20, 200, 140) +
      para('Third paragraph after the picture.') +
      para('Fourth paragraph.'),
  )
  const dir = mkdtempSync(join(tmpdir(), 'docs-float-static-'))
  const docPath = join(dir, 'static-anchor.docx')
  writeFileSync(docPath, docx)

  const launched = await launchShell({ onboardingSeen: true, openFile: docPath })
  try {
    const page = await waitForPageWithUrl(launched.app, '://docs/')
    await page.locator('.doc-page .doc-img-wrap').first().waitFor({ timeout: 30_000 })

    // select it: the anchor icon only renders for the selected picture
    const first = await layout(page)
    await page.mouse.click(first.pictureLeft + 100, first.pictureTop + 60)
    await expect(page.locator('.doc-page .doc-image-anchor-marker')).toBeVisible({ timeout: 10_000 })

    const before = await layout(page)
    expect(before.textTops.length).toBeGreaterThanOrEqual(4)
    expect(before.anchorTop).not.toBeNull()

    // drag the picture down and to the right, far enough to cross two paragraphs
    const start = await press(page)
    await moveTo(page, start.x + 60, start.y + 140)
    await moveTo(page, start.x + 80, start.y + 180)
    await release(page, start.x + 80, start.y + 180)
    await expect.poll(async () => (await layout(page)).pictureTop, { timeout: 10_000 }).toBeGreaterThan(
      before.pictureTop + 80,
    )

    const after = await layout(page)
    // the picture moved ...
    expect(after.pictureLeft).toBeGreaterThan(before.pictureLeft + 30)
    // ... and no line of text did. A sub-3px wobble is re-render rounding; the
    // bug being guarded against moved the text by a whole line (~33 px here).
    expect(after.textTops).toHaveLength(before.textTops.length)
    after.textTops.forEach((top, index) => {
      expect(Math.abs(top - (before.textTops[index] as number))).toBeLessThan(3)
    })
    // the anchor icon stays with its paragraph, as in Word
    expect(after.anchorTop).not.toBeNull()
    expect(Math.abs((after.anchorTop as number) - (before.anchorTop as number))).toBeLessThan(3)
  } finally {
    await closeAndSaveVideo(launched, 'docs-floating-picture-static-anchor')
  }
})
