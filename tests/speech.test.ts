import { expect, it } from 'vitest'
import { languageOf, quoted, toSpeak } from '../src/renderer/src/speech'

it('guesses the language, to choose a voice', () => {
  expect(['The cat is on the table and it is asleep.', 'Le chat est sur la table et il dort pour une heure.', 'Die Katze ist nicht auf dem Tisch und das ist gut.', 'El gato está en la mesa y los perros no.', 'Il gatto è sulla sedia che non è di legno.', 'مرحبا كيف حالك اليوم', 'Привет, как дела?', '今日はとてもいい天気です', 'npm install'].map(languageOf)).toEqual(['en', 'fr', 'de', 'es', 'it', 'ar', 'ru', 'ja', 'en'])
})
it('reads what a person would read, in short parts', () => {
  expect(toSpeak('# Result\n\nI fixed **two** mistakes in `cart.js`. See [the page](https://a.b/c).\n\n```js\nconst x = 1\n```\n\n- First\n- Second\n\n| A | B |\n|---|---|\n| 1 | 2 |')).toEqual(['Result', 'I fixed two mistakes in cart.js.', 'See the page.', 'First', 'Second', 'A B', '1 2'])
  const long = toSpeak('word '.repeat(300))
  expect([Math.max(...long.map((p) => p.length)) <= 220, long.join(' ').split(' ').length]).toEqual([true, 300])
  expect(toSpeak('```\nonly code\n```')).toEqual([])
})
it('quotes each line, and not more than a message can take', () => {
  expect(quoted('one\n\ntwo\n')).toBe('> one\n>\n> two\n\n')
  expect(quoted('x'.repeat(9000)).length).toBeLessThan(4010)
})
