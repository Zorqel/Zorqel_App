import { BUILT_IN } from '../../shared/types'
import type { Connections } from '../connections'
import type { Gateway } from '../gateway'
import type { Strata } from './strata'

/** Makes the built-in model one of Zorqel's models. Its calls take the same way as all others. */
export function connectStrata(strata: Strata, connections: Connections, gateway: Gateway): void {
  const ref = () => connections.models().find((m) => m.connectionId === BUILT_IN)?.id
  connections.builtIn = strata
  strata.prove = async () => {
    await connections.showBuiltIn(true)
    const id = ref()
    if (!id) throw new Error('The engine started, but offers no model.')
    const { model } = await gateway.check(id)
    if (model.tools !== 'yes') throw new Error('The engine answered, but a tool call did not work.')
    await connections.readContext(id)
    connections.onChange()
  }
  strata.onStarted = async () => {
    const id = ref()
    if (!id) return
    // Whether it sees pictures depends on how it was loaded.
    connections.setDetected(id, { images: strata.sees() ? 'yes' : 'no' })
    await connections.readContext(id)
    connections.onChange()
  }
  strata.speak = async (step, signal) => { const id = ref(); if (!id) throw new Error('The model is not in the list of models.'); await gateway.measure(id, step.prompt, step.tokens, signal) }
  // The lists in the window are read again.
  strata.onRemoved = async () => { await connections.showBuiltIn(false); connections.onChange() }
}

const GB = 1024 ** 3
/** For Brain, before it tries out a program next to the loaded model. The limits are careful guesses. */
export async function tightRoom(strata: Pick<Strata, 'room'>): Promise<{ text: string; stop: boolean } | null> {
  const room = await strata.room()
  if (!room) return null
  const say = (n: number) => `${(n / GB).toFixed(1)} GB`
  if (room.memory < GB) return { stop: true, text: `Only ${say(room.memory)} of memory is free, and the PC could freeze. Close other programs.` }
  if (room.memory < 2 * GB) return { stop: false, text: `Only ${say(room.memory)} of memory is free next to the model. The test may be slow.` }
  if (room.graphics !== null && room.graphics < GB / 2) return { stop: false, text: `Only ${say(room.graphics)} of graphics memory is free next to the model. A program that needs the graphics card may be slow or not start.` }
  return null
}
