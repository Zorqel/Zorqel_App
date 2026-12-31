import { BUILT_IN, type Connections } from '../connections'
import type { Gateway } from '../gateway'
import type { Strata } from './strata'

/** Makes the built-in model one of Zorqel's models. Its calls take the same way as all others. */
export function connectStrata(strata: Strata, connections: Connections, gateway: Gateway): void {
  connections.builtIn = () => strata.address()
  strata.prove = async () => {
    await connections.showBuiltIn(true)
    const ref = connections.models().find((m) => m.connectionId === BUILT_IN)?.id
    if (!ref) throw new Error('The engine started, but offers no model.')
    const { model } = await gateway.check(ref)
    if (model.tools !== 'yes') throw new Error('The engine answered, but a tool call did not work.')
    await connections.readContext(ref)
  }
  strata.onRemoved = () => connections.showBuiltIn(false)
}
