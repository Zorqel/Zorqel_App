/** How the built-in model is loaded. null means "Recommended". Nothing else can be changed: address, key and privacy are Zorqel's own. */
export interface LoadSettings {
  /** Tokens. */
  context: number | null
  /** How many tokens the draft layer guesses ahead. 0: off. */
  drafting: number | null
  pictures: 'off' | 'card' | 'processor' | null
  /** How exactly the conversation memory is kept. */
  memory: 'fp16' | 'int8' | 'k8v4' | 'q4_0' | null
  /** Graphics memory that stays free, in MiB. */
  reserve: number | null
  answers: number | null
  effort: 'off' | 'low' | 'high' | 'xhigh' | null
  effortPosition: 'start' | 'end' | null
  /** Tokens. 0: no limit. */
  thinkingLimit: number | null
  fitOutput: boolean | null
  temperature: number | null; topP: number | null; topK: number | null; minP: number | null
  /** Tokens of a conversation that stay on the graphics card. */
  contextOnCard: number | null
  pictureTokens: number | null
  draftSure: number | null
  draftWords: 'cjk' | 'en' | 'latin' | 'fr' | 'cyrillic' | 'arabic' | null
  /** Seconds. 0: never. */
  silence: number | null
}
export type LoadKey = keyof LoadSettings
export const RECOMMENDED: LoadSettings = { context: null, drafting: null, pictures: null, memory: null, reserve: null, answers: null, effort: null, effortPosition: null, thinkingLimit: null, fitOutput: null, temperature: null, topP: null, topK: null, minP: null, contextOnCard: null, pictureTokens: null, draftSure: null, draftWords: null, silence: null }

type Value = string | number | boolean
export interface LoadField {
  key: LoadKey; group: 'Main' | 'Answers' | 'Memory' | 'Pictures' | 'Drafting' | 'Running'; label: string; hint: string
  /** What can be chosen. Without it, a number between min and max. */
  choices?: [Value, string][]
  min?: number; max?: number; whole?: boolean
}
const count = (n: number): [number, string] => [n, `${n.toLocaleString('en-US')} tokens`], gigabytes = (n: number): [number, string] => [n * 1024, `${n} GB`]
/** The page, its search and the check all use this list. */
export const LOAD_FIELDS: LoadField[] = [
  { key: 'context', group: 'Main', label: 'Context', hint: 'How much of a conversation fits. More takes more memory.', choices: [8192, 16_384, 32_768, 65_536, 131_072, 262_144].map(count), min: 4096, max: 262_144, whole: true },
  { key: 'drafting', group: 'Main', label: 'Drafting', hint: 'A small extra part guesses the next tokens, and the model checks them. The answers stay the same. It takes about 0.6 GB.', choices: [[0, 'Off'], [2, '2 tokens ahead'], [3, '3 tokens ahead'], [4, '4 tokens ahead']] },
  { key: 'pictures', group: 'Main', label: 'Pictures', hint: 'Lets the model see pictures in Chat and in Brain. It takes some graphics memory.', choices: [['off', 'Off'], ['card', 'Read by the graphics card'], ['processor', 'Read by the processor, slower']] },
  { key: 'memory', group: 'Main', label: 'Conversation memory', hint: 'Less exact takes less memory, and answers can get worse.', choices: [['fp16', 'Full (fp16)'], ['int8', 'Normal (int8)'], ['k8v4', 'Smaller (k8v4)'], ['q4_0', 'Smallest (q4_0)']] },
  { key: 'reserve', group: 'Main', label: 'Graphics memory left free', hint: 'For your screen and other programs. More makes the model slower.', choices: [1, 1.5, 2, 3, 4, 6].map(gigabytes), min: 0, max: 65_536, whole: true },
  { key: 'answers', group: 'Main', label: 'Answers at the same time', hint: 'For more people or devices. Each answer gets slower.', choices: [[1, 'One'], [2, 'Two'], [3, 'Three'], [4, 'Four']] },
  { key: 'effort', group: 'Answers', label: 'Effort by default', hint: 'How much it thinks when a request does not say it.', choices: [['off', 'Off'], ['low', 'Low'], ['high', 'High'], ['xhigh', 'Extra high']] },
  { key: 'thinkingLimit', group: 'Answers', label: 'Thinking limit', hint: 'The most tokens it may think. 0 is no limit.', min: 0, max: 262_144, whole: true },
  { key: 'effortPosition', group: 'Answers', label: 'Place of the effort', hint: 'At the end, a change of the effort does not make it read the conversation again.', choices: [['start', 'At the start'], ['end', 'At the end']] },
  { key: 'fitOutput', group: 'Answers', label: 'Fit the output to the context', hint: 'Shortens the longest allowed answer when it does not fit. Off: the request fails.', choices: [[true, 'On'], [false, 'Off']] },
  { key: 'temperature', group: 'Answers', label: 'Temperature', hint: 'Higher is more varied. 0 always takes the most likely word.', min: 0, max: 5 },
  { key: 'topP', group: 'Answers', label: 'Top P', hint: 'Share of likely words to choose from.', min: 0.01, max: 1 },
  { key: 'topK', group: 'Answers', label: 'Top K', hint: 'Number of likely words, 1 to 64.', min: 1, max: 64, whole: true },
  { key: 'minP', group: 'Answers', label: 'Min P', hint: 'Drops very unlikely words.', min: 0, max: 1 },
  { key: 'contextOnCard', group: 'Memory', label: 'Context on the graphics card', hint: 'Tokens that stay there. Older ones move to the normal memory, which is slower.', choices: [8192, 16_384, 32_768, 65_536, 131_072].map(count), min: 4096, max: 262_144, whole: true },
  { key: 'pictureTokens', group: 'Pictures', label: 'Detail of pictures', hint: 'The most tokens for one picture. More shows small text better and takes longer.', min: 64, max: 4096, whole: true },
  { key: 'draftSure', group: 'Drafting', label: 'How sure a guess must be', hint: '0 to 1. Lower guesses more often, and more guesses are wrong.', min: 0, max: 1 },
  { key: 'draftWords', group: 'Drafting', label: 'Languages of the draft part', hint: 'Text in other languages stays right, but gets no faster.', choices: [['cjk', 'English, Chinese, Japanese, Korean'], ['en', 'Only English and code'], ['latin', 'German, Spanish, French, Polish'], ['fr', 'French'], ['cyrillic', 'Cyrillic'], ['arabic', 'Arabic']] },
  { key: 'silence', group: 'Running', label: 'Give up when nothing comes', hint: 'Seconds without a sign of the engine until a request ends. 0 is never.', min: 0, max: 86_400, whole: true }
]

/** Takes only known settings with values that make sense. Says in plain words what is wrong. */
export function checkLoad(raw: unknown): LoadSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('These are not settings.')
  const out: Record<string, Value | null> = { ...RECOMMENDED }
  for (const [key, value] of Object.entries(raw)) {
    const f = LOAD_FIELDS.find((x) => x.key === key)
    if (!f) throw new Error(`"${key.slice(0, 60)}" is not a setting that can be changed here.`)
    if (value === null) continue
    const inRange = f.min !== undefined && typeof value === 'number' && Number.isFinite(value) && value >= f.min && value <= f.max! && (!f.whole || Number.isInteger(value))
    if (!inRange && !f.choices?.some(([v]) => v === value)) throw new Error(`${f.label}: ${f.min !== undefined ? `use a ${f.whole ? 'whole ' : ''}number from ${f.min} to ${f.max}` : `use ${f.choices!.map(([v]) => JSON.stringify(v)).join(', ')}`}, or null for the recommended value.`)
    out[key] = value as Value
  }
  return out as unknown as LoadSettings
}
export const sameLoad = (a: LoadSettings, b: LoadSettings): boolean => LOAD_FIELDS.every(({ key }) => a[key] === b[key])
/** Only what differs from the recommended values. */
export const chosenLoad = (s: LoadSettings): Partial<LoadSettings> => Object.fromEntries(LOAD_FIELDS.filter(({ key }) => s[key] !== null).map(({ key }) => [key, s[key]]))
export const loadText = (f: LoadField, v: Value | null): string => (v === null ? 'Recommended' : f.choices?.find(([c]) => c === v)?.[1] ?? (f.key === 'reserve' ? `${v} MiB` : typeof v === 'number' ? v.toLocaleString('en-US') : String(v)))

/** Measured on this device. Speeds are in tokens per second. */
export interface Measured { at: number; settings: LoadSettings; /** Memory was short, so it ran with less than chosen. */ lowered: boolean; reading: number; code: number; text: number }
