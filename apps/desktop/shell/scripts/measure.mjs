// Time to a usable window and memory of the whole app. Prints one JSON line, then quits gracefully.
// Usage: node scripts/measure.mjs <path to Finora.exe> [label]
import fs from 'node:fs'
import path from 'node:path'
import {
  closeApp, connectCdp, dataDir, launchApp, listProcesses, log, postmasterPid, requireExe, runMain,
  sleep, treeOf, waitForFirstHeading, waitForMain,
} from './lib.mjs'

const MB = 1048576
const mb = (bytes) => Math.round((bytes / MB) * 10) / 10
const sum = (list) => list.reduce((total, p) => total + p.ws, 0)

function dirSize(dir) {
  let total = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size
  }
  return total
}

await runMain('measure', async () => {
  const exe = requireExe(process.argv[2])
  const label = process.argv[3] || 'run'
  const app = launchApp(exe)
  const browser = await connectCdp(app.port)
  const page = await waitForMain(browser)
  const first = await waitForFirstHeading(page)
  const msToWindow = Date.now() - app.t0
  await sleep(15000)

  const all = listProcesses()
  const electron = all.filter((p) => p.path.toLowerCase() === exe.toLowerCase())
  const api = treeOf(app.pid, all).filter((p) => /^FinoraApi.*\.exe$/i.test(p.name))
  const pgPid = postmasterPid(dataDir())
  const postgres = pgPid ? treeOf(pgPid, all).filter((p) => p.name.toLowerCase() === 'postgres.exe') : []
  const result = {
    label,
    firstHeading: first,
    msToWindow,
    electronMB: mb(sum(electron)),
    electronProcs: electron.length,
    apiMB: mb(sum(api)),
    postgresMB: mb(sum(postgres)),
    postgresProcs: postgres.length,
    totalMB: mb(sum(electron) + sum(api) + sum(postgres)),
    installDirMB: mb(dirSize(path.dirname(exe))),
    note: 'working sets; shared memory is counted in each process, so the sum overstates',
  }
  log(`MEASURE ${JSON.stringify(result)}`)
  console.log(JSON.stringify(result))
  await closeApp(app, browser)
})
