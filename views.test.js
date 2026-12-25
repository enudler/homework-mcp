import test from 'node:test'
import assert from 'node:assert/strict'
import { assignment, result, home, telegramText } from './views.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const bdi = s => `<bdi dir="ltr">${s}</bdi>`

const make = (over = {}) => ({
  id: 'abc', title: 't', subject: 's', intro: '', passage: '', source_url: '', created_at: 0, submitted_at: 0, score: 50,
  questions: [{ type: 'text', q: 'q', answer: 'a', points: 1 }], answers: [''], results: [{ score: 0, feedback: '' }], ...over,
})
// The question text is the simplest way through the helper.
const shown = text => assignment(make({ questions: [{ type: 'text', q: text }] }))
  .match(/<span class="n">1\.<\/span><span class="bidi">([\s\S]*?)<\/span><\/label>/)[1]

test('arithmetic is wrapped so it reads left to right', () => {
  for (const [text, run] of [
    ['כמה זה 12 - 5 ?', '12 - 5'],
    ['התשובה היא 20 - 5 = 15', '20 - 5 = 15'],
    ['20 : 4 + 3 = ?', '20 : 4 + 3 = ?'],
    ['1/2 + 3/4', '1/2 + 3/4'],
    ['5 > 3', '5 > 3'],
    ['3 <= 4', '3 <= 4'],
    ['-5', '-5'],
    ['הטמפרטורה -5 מעלות', '-5'],
    ['5 - (-3) = 8', '5 - (-3) = 8'],
    ['(3 + 4) × 2 = __', '(3 + 4) × 2 = __'],
    ['שאלה 3: 5 + 2', '5 + 2'],
    ['(ראו 5 + 3)', '5 + 3'],
  ]) assert.equal(shown(text), esc(text).replace(esc(run), bdi(esc(run))), text)
})

test('other text is only escaped', () => {
  for (const text of ['ב-5 בבוקר', 'בְּ-5 בַּבֹּקֶר', '3-5', '3–5', '25/12/2026', '25.12', '10:30', 'שלום לכולם', 'Read the story.', "it's", '']) {
    assert.equal(shown(text), esc(text), text)
  }
  assert.equal(shown(null), '')
  assert.equal(shown(undefined), '')
  assert.ok(result(make()).includes('<span class="meta">לא נכתבה תשובה</span>'))
})

test('HTML next to arithmetic shows as text', () => {
  assert.equal(shown('<img src=x> 2 + 2'), `&lt;img src=x&gt; ${bdi('2 + 2')}`)
  // "(1)> 2" reads as a comparison, so it joins the run. Still no raw tag.
  assert.equal(shown('<img src=x onerror=alert(1)> 2 + 2'), `&lt;img src=x onerror=alert${bdi('(1)&gt; 2 + 2')}`)
  assert.equal(shown('"><script>'), '&quot;&gt;&lt;script&gt;')
})

test('every place that shows text isolates arithmetic', () => {
  const a = make({
    title: 'title 1 + 1', subject: 'subject 2 + 2', intro: 'intro 3 + 3', passage: 'passage 4 + 4',
    questions: [
      { type: 'single', q: 'question 5 + 5', options: ['option 6 + 6', 'b'], correct: 0, points: 1 },
      { type: 'text', q: 'q', answer: 'model 7 + 7', points: 1 },
    ],
    answers: [0, 'answer 8 + 8'], results: [{ score: 1 }, { score: 0, feedback: 'feedback 9 + 9' }],
  })
  const open = assignment(a), done = result(a), list = home('Dana', [a], false, null)
  const has = (html, n) => assert.ok(html.includes(bdi(`${n} + ${n}`)), `${n} + ${n}`)
  for (const n of [1, 2, 3, 4, 5, 6]) has(open, n)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) has(done, n)
  for (const n of [1, 2]) has(list, n)
})

test('a long run of digits, operators and parentheses is quick', () => {
  const started = Date.now()
  for (const text of ['1+(2)-'.repeat(900), '('.repeat(5000) + '1+1', '1+1' + ')'.repeat(5000), '1' + ' '.repeat(5000), '9'.repeat(5000)]) shown(text)
  assert.ok(Date.now() - started < 3000)
})

const iso = s => `\u2066${s}\u2069`

test('the tab title uses isolate characters, not markup', () => {
  const a = make({ title: 'תרגיל 12 - 5' })
  for (const html of [assignment(a), result(a)]) assert.ok(html.includes(`<title>תרגיל ${iso('12 - 5')}</title>`))
})

test('the Telegram report isolates arithmetic and leaves the link alone', () => {
  const url = 'https://dana.example.com/a/1-2'
  const a = make({
    title: 'title 1 + 1', subject: 'subject 2 + 2',
    questions: [
      { type: 'single', q: 'question 5 > 3', options: ['option 6 < 7', '-5'], correct: 0, points: 1 },
      { type: 'text', q: '20 : 4 + 3 = ?', answer: '1/2 + 3/4', points: 1 },
    ],
    answers: [1, 'answer 8 + 8'], results: [{ score: 0 }, { score: 0, feedback: 'feedback 9 + 9' }],
  })
  const text = telegramText('Dana', a, url).join('\n')
  for (const run of ['1 + 1', '2 + 2', '5 > 3', '6 < 7', '-5', '20 : 4 + 3 = ?', '1/2 + 3/4', '8 + 8', '9 + 9']) assert.ok(text.includes(iso(run)), run)
  assert.ok(text.split('\n').includes(url))
  assert.ok(!text.includes('<bdi'))
})

test('an expression cut by the Telegram slice keeps its marks in pairs', () => {
  const long = '1 + '.repeat(200)
  const a = make({ questions: [{ type: 'text', q: long, answer: long, points: 1 }], answers: [long] })
  const text = telegramText('Dana', a, 'https://dana.example.com/a/1').join('\n')
  const count = c => text.split(c).length - 1
  assert.equal(count('\u2066'), 3)
  assert.equal(count('\u2069'), 3)
})
