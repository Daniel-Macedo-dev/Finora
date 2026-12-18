// A second launch exits at once; one main window process and one API tree remain.
// Usage: node scripts/second-instance.mjs <path to Finora.exe>
import { spawn } from 'node:child_process'
import {
  closeApp, connectCdp, isMainProcess, launchApp, listProcesses, log, requireExe, runMain, sleep,
  treeOf, waitForMain,
} from './lib.mjs'

await runMain('second-instance', async () => {
  const exe = requireExe(process.argv[2])
  const app = launchApp(exe)
  const browser = await connectCdp(app.port)
  await waitForMain(browser)

  // The jpackage launcher forks the JVM under the same image name: 2 processes are one API.
  const apiCount = (all) => treeOf(app.pid, all).filter((p) => /^FinoraApi.*\.exe$/i.test(p.name)).length
  const apisBefore = apiCount(listProcesses())
  const second = spawn(exe, [], { stdio: 'ignore' })
  const exited = await Promise.race([
    new Promise((resolve) => second.once('exit', (code) => resolve(code))),
    sleep(10000).then(() => 'timeout'),
  ])
  if (exited === 'timeout') {
    second.kill()
    throw new Error('the second instance did not exit within 10 s')
  }
  log(`second instance exited with ${exited}`)

  const all = listProcesses()
  const mains = all.filter((p) => isMainProcess(p, exe))
  const apisAfter = apiCount(all)
  if (mains.length !== 1) throw new Error(`expected 1 main Finora.exe, found ${mains.length}`)
  if (apisBefore < 1 || apisAfter !== apisBefore) throw new Error(`API processes before ${apisBefore}, after ${apisAfter}`)
  log('SECOND INSTANCE REFUSED')

  await closeApp(app, browser)
})
