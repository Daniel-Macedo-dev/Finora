// Builds icon.ico from the two SVG sources in this folder. Run from the repository root:
//   node apps/desktop/shell/build/make-icons.mjs [--sheet <dir>]
// It rasterizes with the Playwright the web app already installs (npm --prefix apps/web ci)
// and the Edge of the machine. --sheet also writes icon-sheet.png, for looking at the result.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const web = path.resolve(here, '..', '..', '..', 'web')
const { chromium } = createRequire(path.join(web, 'package.json'))('@playwright/test')

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const SMALL_UP_TO = 32

const flag = process.argv.indexOf('--sheet')
const sheetDir = flag === -1 ? null : process.argv[flag + 1]
if (flag !== -1 && !sheetDir) throw new Error('--sheet needs a folder')

const source = (file) => fs.readFileSync(file, 'utf8')
const master = source(path.join(here, 'icon.svg'))
const small = source(path.join(here, 'icon-small.svg'))
const dataUrl = (type, content) => `data:${type};base64,${Buffer.from(content).toString('base64')}`

/**
 * Moves each corner of the F onto a whole pixel of this size, so no edge is blurred (16 and 32
 * already are on the small source's grid). A corner halfway between two pixels goes up or left.
 */
function snap(svg, size) {
  const grid = Number(/viewBox="0 0 (\d+)/.exec(svg)[1])
  const corner = (value) => (Math.ceil((value * size) / grid - 0.5) * grid) / size
  return svg.replace(/points="([^"]+)"/, (_, points) => `points="${points.split(/[ ,]+/).map(corner).join(' ')}"`)
}

/** The SVG as a size x size PNG, transparent around the tile. */
async function rasterize(page, svg, size) {
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${snap(svg, size)}`,
  )
  return page.screenshot({ clip: { x: 0, y: 0, width: size, height: size }, omitBackground: true })
}

/** An .ico with one PNG entry per image. */
function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16)
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, png }, index) => {
    const at = 6 + index * 16
    header.writeUInt8(size % 256, at) // 0 stands for 256
    header.writeUInt8(size % 256, at + 1)
    header.writeUInt16LE(1, at + 4) // planes
    header.writeUInt16LE(32, at + 6) // bits per pixel
    header.writeUInt32LE(png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...images.map((image) => image.png)])
}

/** Every icon size, 1:1 and magnified, then the web marks, on a light and a dark background. */
async function writeSheet(page, images, dir) {
  const picture = (src, size, shown, label) =>
    `<figure><img src="${src}" width="${shown}" height="${shown}"><figcaption>${label ?? size}</figcaption></figure>`
  const webMarks = ['favicon', 'pwa-192', 'pwa-512', 'pwa-maskable'].map((name) => ({
    name,
    src: dataUrl('image/svg+xml', source(path.join(web, 'public', `${name}.svg`))),
  }))
  const panel = (background, ink) => {
    const actual = images.map(({ size, png }) => picture(dataUrl('image/png', png), size, size))
    const magnified = images
      .filter(({ size }) => size <= 64)
      .map(({ size, png }) => {
        const zoom = Math.floor(192 / size)
        return picture(dataUrl('image/png', png), size, size * zoom, `${size} × ${zoom}`)
      })
    const marks = webMarks.map(({ name, src }) => picture(src, 128, 128, name))
    // The launcher may crop a maskable icon down to the circle of 80% of its side.
    const cropped = `<figure><img class="safe" src="${webMarks[3].src}" width="128" height="128"><figcaption>maskable, cropped</figcaption></figure>`
    return (
      `<section style="background:${background};color:${ink}">` +
      `<div>${actual.join('')}</div><div>${magnified.join('')}</div><div>${marks.join('')}${cropped}</div></section>`
    )
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.setContent(
    '<style>html,body{margin:0}section{padding:16px}div{display:flex;align-items:flex-end;gap:24px;margin-bottom:20px}' +
      'figure{margin:0;text-align:center;font:12px "Segoe UI",sans-serif}img{display:block;margin:0 auto 4px;image-rendering:pixelated}' +
      '.safe{clip-path:circle(40%)}</style>' +
      panel('#f3f3f3', '#1c1c1c') +
      panel('#1c1c1c', '#f3f3f3'),
  )
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, 'icon-sheet.png'), fullPage: true })
}

const browser = await chromium.launch({ channel: 'msedge', args: ['--force-color-profile=srgb'] })
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 })
  const images = []
  for (const size of SIZES) {
    images.push({ size, png: await rasterize(page, size <= SMALL_UP_TO ? small : master, size) })
  }
  fs.writeFileSync(path.join(here, 'icon.ico'), ico(images))
  if (sheetDir) await writeSheet(page, images, path.resolve(sheetDir))
} finally {
  await browser.close()
}
