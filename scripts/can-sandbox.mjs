// Says whether this Windows can run the sandbox. GitHub's machines are Windows servers, where it may be missing. Then only the tests without it run.
import { appendFileSync } from 'node:fs'
import { probe } from '@microsoft/mxc-sdk/v1'

let ready = false, why = ''
try { const s = probe({ command: 'cmd.exe', containment: { type: 'processcontainer' } }); ready = s.tier === 'base-container' && !s.needsDaclAugmentation; why = JSON.stringify(s) } catch (e) { why = String(e?.message ?? e) }
console.log(`Sandbox ${ready ? 'ready' : 'not available'}: ${why}`)
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\n`)
