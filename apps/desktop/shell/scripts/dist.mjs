// Builds the unsigned NSIS installers: 0.0.1 from FinoraApi and 0.0.2 from FinoraApiV2.
// In CI only 0.0.1, unless FINORA_BOTH=1. `--only <version>` builds one version.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { stageImage } from './stage-image.mjs'

const root = path.resolve(import.meta.dirname, '..')
const imagesDir = path.resolve(root, '../sidecar/build/out')
const ALL = [
  { version: '0.0.1', image: 'FinoraApi' },
  { version: '0.0.2', image: 'FinoraApiV2' },
]

function fail(message) {
  console.error(`DIST FAILED: ${message}`)
  process.exit(1)
}

const onlyIndex = process.argv.indexOf('--only')
let targets = ALL
if (onlyIndex > 0) {
  const wanted = process.argv[onlyIndex + 1]
  targets = ALL.filter((target) => target.version === wanted)
  if (targets.length === 0) fail(`unknown version "${wanted}" (known: ${ALL.map((t) => t.version).join(', ')})`)
} else if (process.env.CI && process.env.FINORA_BOTH !== '1') {
  targets = [ALL[0]]
}

// Everything must exist before the first (long) build starts.
for (const { image } of targets) {
  const dir = path.join(imagesDir, image)
  if (!fs.existsSync(dir)) {
    const hint = image === 'FinoraApi'
      ? 'powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/sidecar/build-app-image.ps1 -WithWeb'
      : 'the same script with -ExtraMigrationDir apps/api/src/test/resources/desktop-extra-migration/db/migration'
    fail(`app-image missing: ${dir}\nBuild it first: ${hint}`)
  }
}

const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('electron-builder/package.json')), 'cli.js')
const env = {
  ...process.env,
  FINORA_FEED_URL: process.env.FINORA_FEED_URL || 'http://127.0.0.1:57801/',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
}

for (const { version, image } of targets) {
  console.log(`== Finora ${version} from ${image}`)
  stageImage(path.join(imagesDir, image))
  const out = `dist/v${version}`
  fs.rmSync(path.join(root, out), { recursive: true, force: true })
  const result = spawnSync(
    process.execPath,
    [cli, '--win', 'nsis', '--x64', '--publish', 'never',
      `--config.extraMetadata.version=${version}`, `--config.directories.output=${out}`],
    { cwd: root, stdio: 'inherit', env },
  )
  if (result.status !== 0) fail(`electron-builder exited with ${result.status} for ${version}`)
  const installer = path.join(root, out, `Finora-Setup-${version}.exe`)
  for (const file of [installer, `${installer}.blockmap`, path.join(root, out, 'latest.yml')]) {
    if (!fs.existsSync(file)) fail(`expected output missing: ${file}`)
  }
  console.log(`DIST OK ${version} ${(fs.statSync(installer).size / 1048576).toFixed(1)} MB ${installer}`)
}
