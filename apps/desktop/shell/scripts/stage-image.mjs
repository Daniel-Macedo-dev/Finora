// Copies a jpackage app-image of the API to build/api-image/FinoraApi (what electron-builder ships).
// Usage: node scripts/stage-image.mjs --from <app-image dir>   (default ../sidecar/build/out/FinoraApi)
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')

export function stageImage(from) {
  const source = path.resolve(root, from)
  if (!fs.existsSync(source) || !fs.readdirSync(source).some((name) => /^FinoraApi.*\.exe$/i.test(name))) {
    throw new Error(`app-image not found (no FinoraApi*.exe in ${source}). Build it with apps/desktop/sidecar/build-app-image.ps1 -WithWeb`)
  }
  const target = path.join(root, 'build', 'api-image', 'FinoraApi')
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(source, target, { recursive: true })
  console.log(`STAGED ${source} -> ${target}`)
  return target
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf('--from')
  try {
    stageImage(index > 0 ? process.argv[index + 1] : '../sidecar/build/out/FinoraApi')
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
