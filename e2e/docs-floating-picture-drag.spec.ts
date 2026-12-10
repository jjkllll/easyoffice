/**
 * A floating picture (前面 / 衬于文字下方) must drag like Word's:
 *
 *  1. the selection frame — the outline and the resize handles — travels with
 *     the picture while the button is still down, instead of appearing at the
 *     new place only after the drop re-renders the node;
 *  2. it keeps its own size at the text edge and can be dragged past it. The
 *     wrap used to shrink with the column remainder, which flattened the
 *     picture and its frame against the text area, where it could never go on.
 *
 * The pointer is driven with dispatched mouse events: a real press on an <img>
 * starts the browser's native drag-and-drop, which blocks the test's own DOM
 * reads until the drop. The app listens for mousedown/mousemove/mouseup, so
 * synthetic events run exactly the same code.
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeAndSaveVideo, launchShell, waitForPageWithUrl } from './helpers'
import { docxWith, para } from './docs-objects-fixture'

const EMU = 9525

/** a paragraph holding one wrapNone (in front of text) picture, offsets in px */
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

interface Geometry {
  left: number
  top: number
  width: number
  height: number
  transform: string
  /** the outline/handles are children of the wrap, so this counts what moved with it */
  handles: number
}

const geometry = (page: Page): Promise<Geometry> =>
  page.evaluate(() => {
    const wrap = document.querySelector('.doc-page .doc-img-wrap') as HTMLElement | null
    if (!wrap) throw new Error('no picture wrap')
    const rect = wrap.getBoundingClientRect()
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      transform: wrap.style.transform,
      handles: wrap.querySelectorAll('.img-resize-handle').length,
    }
  })

async function pressOnPicture(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const target = (document.querySelector('.doc-page .doc-img-wrap .doc-protected-img') ??
      document.querySelector('.doc-page .doc-img-wrap')) as HTMLElement
    const r = target.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    target.dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: 1,
      }),
    )
    return { x, y }
  })
}

const moveTo = (page: Page, x: number, y: number): Promise<void> =>
  page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1 }),
      )
    },
    { x, y },
  )

const release = (page: Page, x: number, y: number): Promise<void> =>
  page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }),
      )
    },
    { x, y },
  )

test('a floating picture drags its frame along and keeps its size at the text edge', async () => {
  test.setTimeout(180_000)

  // a 240 px picture 520 px into the column: already hanging past the text,
  // which is exactly where the old cap squeezed it
  const docx = await docxWith(para('Before.') + floatPicture(101, 520, 40, 240, 160) + para('After.'))
  const dir = mkdtempSync(join(tmpdir(), 'docs-float-drag-'))
  const docPath = join(dir, 'float-picture.docx')
  writeFileSync(docPath, docx)

  const launched = await launchShell({ onboardingSeen: true, openFile: docPath })
  try {
    const page = await waitForPageWithUrl(launched.app, '://docs/')
    await page.locator('.doc-page .doc-img-wrap').first().waitFor({ timeout: 30_000 })

    const placed = await geometry(page)
    // 1. placed at its own size, not clipped to the room left in the column
    expect(placed.width).toBeGreaterThan(200)
    expect(placed.height).toBeGreaterThan(130)

    // select it so the frame and its handles are on screen
    await page.mouse.click(placed.left + placed.width / 2, placed.top + placed.height / 2)
    await expect(page.locator('.doc-page .img-resize-handle').first()).toBeVisible({ timeout: 10_000 })
    const selected = await geometry(page)
    expect(selected.handles).toBeGreaterThan(0)

    // 2. the frame travels with the picture while the button is still down
    const start = await pressOnPicture(page)
    await moveTo(page, start.x + 90, start.y + 10)
    const during = await geometry(page)
    expect(during.left - selected.left).toBeGreaterThan(60)
    expect(during.transform).not.toBe('')
    expect(during.handles).toBe(selected.handles)

    // 3. dragging further still moves it past the text edge, and the size holds
    await moveTo(page, start.x + 260, start.y + 10)
    await release(page, start.x + 260, start.y + 10)
    await expect.poll(async () => (await geometry(page)).transform, { timeout: 10_000 }).toBe('')

    const dropped = await geometry(page)
    expect(dropped.left).toBeGreaterThan(selected.left + 150)
    expect(Math.round(dropped.width)).toBe(Math.round(selected.width))
    expect(Math.round(dropped.height)).toBe(Math.round(selected.height))
  } finally {
    // the drag dirtied the document: answer the close prompt with "Don't Save"
    await closeAndSaveVideo(launched, 'docs-floating-picture-drag')
  }
})
