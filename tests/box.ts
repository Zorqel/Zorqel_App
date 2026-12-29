import path from 'node:path'
import { nodeHelper } from '../src/main/sandbox/launch'
import { Sandbox } from '../src/main/sandbox/sandbox'
import { BRAIN_DEFAULTS, sandboxLimits } from '../src/shared/brain'

/** The real sandbox, as the app uses it. */
export const testBox = (dir: string): Sandbox => new Sandbox(nodeHelper, path.resolve('vendor/sandbox'), path.join(dir, 'sandbox'), () => sandboxLimits(BRAIN_DEFAULTS))
