/**
 * Word does not reflow a page when you select something on it. Clicking a
 * floating picture and clicking the text must leave every paragraph exactly
 * where it was — the selection chrome (frame, handles, anchor icon) is drawn,
 * not laid out.
 *
 * This failed for a picture anchored ABOVE the text: the selected wrapper grew
 * by the selection border, pushing every paragraph below it down 2 px; clicking
 * the text removed the border again and the page sprang back.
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

const textTops = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const paras = Array.from(document.querySelectorAll('.doc-page p')) as HTMLElement[]
    return paras.map((p) => p.getBoundingClientRect().top)
  })

test('selecting the picture and the text never moves the text', async () => {
  test.setTimeout(180_000)

  const docx = await docxWith(
    para('First line above the picture.') +
      floatPicture(101, 180, 10, 180, 120) +
      para('Second paragraph under the picture.') +
      para('Third paragraph.') +
      para('Fourth paragraph.'),
  )
  const dir = mkdtempSync(join(tmpdir(), 'docs-select-stable-'))
  const docPath = join(dir, 'select-stable.docx')
  writeFileSync(docPath, docx)

  const launched = await launchShell({ onboardingSeen: true, openFile: docPath })
  try {
    const page = await waitForPageWithUrl(launched.app, '://docs/')
    await page.locator('.doc-page .doc-img-wrap').first().waitFor({ timeout: 30_000 })

    const idle = await textTops(page)
    expect(idle.length).toBeGreaterThanOrEqual(4)

    const box = (await page.locator('.doc-page .doc-img-wrap').first().boundingBox())!

    // click the picture, then the text, then the picture again
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.locator('.doc-page .img-resize-handle').first()).toBeVisible({ timeout: 10_000 })
    const onPicture = await textTops(page)

    const second = (await page.locator('.doc-page p').nth(2).boundingBox())!
    await page.mouse.click(second.x + 20, second.y + second.height / 2)
    const onText = await textTops(page)

    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.locator('.doc-page .img-resize-handle').first()).toBeVisible({ timeout: 10_000 })
    const backOnPicture = await textTops(page)

    // selecting the picture must not move a single line (the bug was a 2px slide)
    onPicture.forEach((top, index) => {
      expect(Math.abs(top - (idle[index] as number))).toBeLessThan(0.5)
    })
    onText.forEach((top, index) => {
      expect(Math.abs(top - (idle[index] as number))).toBeLessThan(0.5)
    })
    backOnPicture.forEach((top, index) => {
      expect(Math.abs(top - (idle[index] as number))).toBeLessThan(0.5)
    })
  } finally {
    await closeAndSaveVideo(launched, 'docs-select-stable')
  }
})
