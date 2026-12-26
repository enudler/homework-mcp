import test from 'node:test'
import assert from 'node:assert/strict'
import { assignment, result, home, telegramText } from './views.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const bdi = s => `<bdi dir="ltr">${s}</bdi>`
const iso = s => `\u2066${s}\u2069`

const make = (over = {}) => ({
  id: 'abc', title: 't', subject: 's', intro: '', passage: '', source_url: '', created_at: 0, submitted_at: 0, score: 50,
  questions: [{ type: 'text', q: 'q', answer: 'a', points: 1 }], answers: [''], results: [{ score: 0, feedback: '' }], ...over,
})
// The question text is the simplest way through the helper.
const shown = text => assignment(make({ questions: [{ type: 'text', q: text }] }))
  .match(/<span class="n">1\.<\/span><span class="bidi">([\s\S]*?)<\/span><\/label>/)[1]

// {…} marks what is expected to be isolated.
const check = expected => {
  for (const want of expected) {
    const text = want.replace(/[{}]/g, '')
    assert.equal(shown(text), esc(want).replaceAll('{', '<bdi dir="ltr">').replaceAll('}', '</bdi>'), text)
  }
}

test('arithmetic is wrapped so it reads left to right', () => {
  check([
    'כמה זה {12 - 5} ?', 'התשובה היא {20 - 5 = 15}', '{20 : 4 + 3 = ?}', '{1/2 + 3/4}', '{5 > 3}', '{3 <= 4}', '{-5}',
    'הטמפרטורה {-5} מעלות', '{5 - (-3) = 8}', '{(3 + 4) × 2 = __}', 'שאלה 3: {5 + 2}', '(ראו {5 + 3})', 'ב-{5 + 3}',
    '{? + 3 = 8}', '{5 x 3 = 15}', 'כמה זה {12 - 5 =}', '1) {5 + 3 = ?}', 'כמה זה {12 - 5}?',
  ])
})

test('letters, brackets, degrees, powers, fractions and roots belong to the expression', () => {
  check([
    'פתרו: {x + 5 = 12}', 'פתרו: {x - 5 = 3}', 'חשבו: {a + 3 - 1}', 'מצאו את y: {y = 2 + 3}', 'נתון {5 < x}',
    'פתרו {2x + 3 = 7}', 'חשבו {x² - 4 = 0}', 'פתרו: {3(x + 2) = 15}', 'חשבו {(x + 1)(x - 1)}', '{-x = 4}',
    'הטמפרטורה {-5°C} בבוקר', 'בחוץ {-4°F} עכשיו', 'בחוץ 25°C היום', '{25°C - 5°C}',
    'חשבו {5² - 3 = ?}', 'כמה זה {√16 - 2} ?', 'כמה זה {½ + 2 - 1} ?', 'כמה זה {2½ + 1} ?', 'מהו {√16} ?', 'שטח של 5² מטרים',
  ])
})

test('an expression that is not fully recognised is left as it was', () => {
  check([
    '5 + תפוחים', 'תפוחים + 5 - 2', '5 ס"מ + 3 ס"מ', '12 - 5 = כמה?', 'sin x + 1', 'sin(x + 1) - 2', 'sin (x) + 1',
    'xy + 1 = 5', '5 cm + 3 cm', '|x - 3| = 5', 'x_1 + 2', "f'(x) + 1", '5! + 3', '5 + 3 → 8', '$5 + $3', '5 + 3$',
    '2 1/2 + 1', '3 (x + 2) = 15', '3(x + ילדים)', 'f(1, 2) = 3', '5 + 3) = 8', '[5 + 3) - 1', '5 + 3 -', 'C++',
    'תרגיל 3 - חיבור', '5 + .5', '(-', '5 + (-',
  ])
})

test('a carriage return ends a line, as a textarea sends it', () => {
  check(['התשובה {20 - 5 = 15}\r\nכי ככה', '{12 - 5}\r\n{8 - 3}\r\nסוף', 'x\r\n{5 + 3}'])
  const a = make({ answers: ['התשובה 20 - 5 = 15\r\nכי ככה'] })
  assert.ok(result(a).includes(bdi('20 - 5 = 15')))
  assert.ok(telegramText('Dana', a, 'https://dana.example.com/a/1').join('\n').includes(iso('20 - 5 = 15')))
})

test('a list label with a closing bracket stays outside', () => {
  check([
    'א) {12 - 5 = ?}', '(א) {20 - 5 = ?}', 'תרגיל ב) {8 - 3}', 'א] {8 - 3}', '(א] {8 - 3}', 'א) {(5 + 3) × 2}',
    'א) {-5 + 3}', 'א) {? + 3 = 8}', '1) {? + 3 = 8}', '(א) {__ + 3 = 8}', 'א){12 - 5 = ?}', '(א){12 - 5}', '1) {12 - 5 = ?}', 'א. {12 - 5 = ?}',
  ])
})

test('a remark in brackets after an expression stays outside', () => {
  check([
    'כמה זה {12 - 5} (בלי מחשבון)?', 'התשובה היא {12 - 5 = 7} (ולא 8)', '{8 - 3 = ?} (2 נקודות)',
    'פתרו: {45 + 17 = ?} (בעזרת ישר המספרים)', '{20 - 5} [רמז: עשרות]',
  ])
  // An operator or nothing between them: the bracket may be part of the expression.
  check(['5 + (שלושה) = 8', '12 - 5(בלי מחשבון)', '3(x + ילדים)'])
})

test('ordinary homework sentences', () => {
  check([
    'כמה זה {12 - 5} (בלי מחשבון)?',
    'התשובה היא {12 - 5 = 7} (ולא 8)',
    '{8 - 3 = ?} (2 נקודות)',
    'פתרו: {45 + 17 = ?} (בעזרת ישר המספרים)',
    '{20 - 5} [רמז: עשרות]',
    '(בלי מחשבון) {12 - 5 = ?}',
    '[אתגר] {9 × 8 = ?}',
    'א) {12 - 5 = ?}',
    '(ב) {20 - 5 = ?}',
    'א){12 - 5 = ?}',
    '3. {14 - 6 = ?}',
    'תרגיל 2: {30 - 12 = ?}',
    'כמה זה {7 + 8}? וכמה זה {15 - 9}?',
    'פתרו: {6 × 7}, {8 × 9}, {54 : 6}.',
    'אם {10 - 4 = 6}, אז כמה זה {10 - 6}?',
    'הילד כתב "{12 - 5 = 7}" במחברת.',
    'התרגיל \'{9 - 2}\' קל.',
    'יש {12 - 5} תפוחים בסל.',
    '{100 - 25} ס"מ',
    '{3 + 4} ק"מ (בערך)',
    'כמה זה {50% - 20%} מהכיתה?',
    '{50% + 25% = ?}',
    'לדנה היו {20₪ - 5₪} בארנק.',
    'המחיר: {₪20 - ₪5 = ₪15}',
    'המחיר: {20 ₪ - 5 ₪ = 15 ₪}',
    'נשארו {15 - 7 = 8 ₪} בקופה',
    '{12 - 5 = ?}',
    '{8 + 6 = ?}',
    'שורה ראשונה: {12 - 5}\nשורה שנייה: {8 - 3} (קל)',
    '{8 - 3 = ?} (3)',
    '{8 - 3 = ?} (3 נק\')',
    '{12 - 5 = ____} (השלימו)',
    '{12 - 5 =} (השלימו)',
    'תרגיל 2 ({12 - 5} בלי מחשבון)',
    'חשבו {(12 - 5)} ואז הוסיפו 3',
    'כמה זה {12 - 5}?!',
    'מה גדול יותר: {5 + 3} או {9 - 2}?',
    '{12 - 5 = 7}; {8 - 3 = 5}',
    'לפני: {12 - 5} (כלומר {10 - 3})',
    'התשובה: 7 ',
  ])
})

test('a detached percent or degree sign leaves the text as it was', () => {
  check(['כמה זה 20 - 5 %?', '50 % + 10', '% 5 - 3', 'בחוץ 25 - 5 ° היום', '5 - 2 °C'])
})

test('a maqaf joins a Hebrew prefix, and an ellipsis is punctuation', () => {
  check(['מ־{3 + 4 = ?}', 'כמה זה ב־{20 - 5} ?', 'בְּ־{5 + 3}', 'ב־5 בבוקר', 'התשובה היא {12 - 5 = 7}…', 'אז…{8 - 3}', '{8 - 3} …'])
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
  assert.equal(shown('<img src=x> ואז 2 + 2'), `&lt;img src=x&gt; ואז ${bdi('2 + 2')}`)
  // ">" joins "2 + 2" to the tag's last letter, so it stays as it was. Still no raw tag.
  for (const text of ['<img src=x> 2 + 2', '<img src=x onerror=alert(1)> 2 + 2']) assert.equal(shown(text), esc(text))
  assert.equal(shown('"><script>'), '&quot;&gt;&lt;script&gt;')
})

test('every place that shows text isolates arithmetic', () => {
  const a = make({
    title: 'כותרת 1 + 1', subject: 'נושא 2 + 2', intro: 'הקדמה 3 + 3', passage: 'קטע 4 + 4',
    questions: [
      { type: 'single', q: 'שאלה 5 + 5', options: ['אפשרות 6 + 6', 'b'], correct: 0, points: 1 },
      { type: 'text', q: 'q', answer: 'דוגמה 7 + 7', points: 1 },
    ],
    answers: [0, 'תשובה 8 + 8'], results: [{ score: 1 }, { score: 0, feedback: 'משוב 9 + 9' }],
  })
  const open = assignment(a), done = result(a), list = home('Dana', [a], false, null)
  const has = (html, n) => assert.ok(html.includes(bdi(`${n} + ${n}`)), `${n} + ${n}`)
  for (const n of [1, 2, 3, 4, 5, 6]) has(open, n)
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) has(done, n)
  for (const n of [1, 2]) has(list, n)
})

test("a parent's note on a correction is isolated and escaped", () => {
  const a = make({ results: [{ score: 1, correction: { original: 0, note: '<b> כי 12 - 5 = 7' } }] })
  assert.ok(result(a).includes(`<p class="bidi">&lt;b&gt; כי ${bdi('12 - 5 = 7')}</p>`))
})

const single = { type: 'single', q: 'q', options: ['a', 'b', 'c'], correct: 0, points: 1 }
const multi = { type: 'multi', q: 'q', options: ['a', 'b', 'c'], correct: [2, 0], points: 1 }
// One question on a result page, with what the child answered and how it was graded.
const graded = (question, answer, res, explanation = 'MARK') =>
  result(make({ questions: [{ ...question, ...(explanation && { explanation }) }], answers: [answer], results: [res] }))
const why = '<p class="meta">הסבר:</p><p class="bidi why">MARK</p>'

test('the explanation shows once the answer has its grade', () => {
  const text = { type: 'text', q: 'q', answer: 'a', points: 1 }
  for (const html of [
    graded(single, 0, { score: 1 }), graded(single, 1, { score: 0 }), graded(multi, [0], { score: 0.5 }),
    graded(text, 'x', { score: 0.5, feedback: 'f' }), graded({ ...text, type: 'photo' }, '📷 תמונה', { score: 1 }),
  ]) assert.ok(html.includes(why))
})

test('no explanation while an answer waits, for an unreadable photo, or after a correction', () => {
  const photo = { type: 'photo', q: 'q', answer: 'a', points: 1 }
  for (const html of [
    graded({ ...photo, type: 'text' }, 'x', { score: null }),
    graded(photo, '📷 תמונה', { score: null }),
    graded(photo, '📷 תמונה', { score: null, unreadable: true }),
    graded(single, 1, { score: 0, correction: { original: 0 } }),
    graded(photo, '📷 תמונה', { score: 1, correction: { original: 0 } }),
  ]) assert.ok(!html.includes('MARK') && !html.includes('הסבר'))
})

test('a question without an explanation has no empty part', () => {
  for (const html of [graded(single, 1, { score: 0 }, ''), graded(single, 0, { score: 1 }, '')]) {
    assert.ok(!html.includes('הסבר') && !html.includes('undefined') && !html.includes('class="bidi why"'))
  }
})

test('the explanation is escaped and its arithmetic isolated', () => {
  assert.ok(graded(single, 0, { score: 1 }, '<b> כי 12 - 5 = 7').includes(`<p class="bidi why">&lt;b&gt; כי ${bdi('12 - 5 = 7')}</p>`))
})

const hasPractice = html => html.includes('<div class="practice"')

test('a missed choice question offers a practice try, with the answer still visible without the script', () => {
  for (const [question, answer, score] of [[single, 1, 0], [single, null, 0], [multi, [0], 0.5], [multi, [], 0]]) {
    const html = graded(question, answer, { score })
    assert.ok(hasPractice(html), `${question.type} ${answer}`)
    assert.match(html, /<div class="practice" data-right="[\d,]+" hidden>/)
    // The explanation waits with the answer, and the answer itself is not hidden by the server.
    assert.match(html, /<div class="answer" tabindex="-1">(?:(?!<\/div><\/div>)[\s\S])*התשובה הנכונה/)
    assert.ok(html.indexOf(why) > html.indexOf('<div class="answer"'))
    assert.equal(html.split('<script>').length - 1, 2)
    assert.ok(!html.includes('<form'))
  }
})

test('no practice for a right, written or corrected question, and then no practice script', () => {
  for (const html of [
    graded(single, 0, { score: 1 }),
    graded(multi, [0, 2], { score: 1 }),
    graded({ type: 'text', q: 'q', answer: 'a', points: 1 }, 'x', { score: 0 }),
    graded({ type: 'photo', q: 'q', answer: 'a', points: 1 }, '📷 תמונה', { score: 0 }),
    graded(single, 1, { score: 0, correction: { original: 0 } }),
  ]) {
    assert.ok(!hasPractice(html) && !html.includes('class="answer"'))
    assert.equal(html.split('<script>').length - 1, 1)
  }
})

test('the practice options mark the earlier picks, and the right indexes are sorted', () => {
  const html = graded(multi, [1], { score: 0 })
  assert.ok(html.includes('data-right="0,2"'))
  assert.deepEqual(multi.correct, [2, 0])
  const box = html.slice(html.indexOf('<div class="practice"'), html.indexOf('<p class="try-status"'))
  assert.equal(box.match(/type="checkbox" name="try0" value="\d" autocomplete="off"/g).length, 3)
  assert.equal(box.split('הבחירה הקודמת').length - 1, 1)
  assert.match(box, /value="1"[^>]*><span class="bidi">b<\/span><span class="meta" style="flex:none">הבחירה הקודמת/)
  assert.ok(box.includes('אפשר לסמן יותר מתשובה אחת') && !box.includes('התשובה הנכונה'))
  assert.ok(graded(single, 1, { score: 0 }).includes('type="radio" name="try0"'))
})

test('5,000 characters of anything the tokenizer accepts are quick', () => {
  const units = [
    '1', '.', ',', ' ', '\t', '\u00a0', '\n', '(', ')', '[', ']', '+', '-', '−', '–', '×', '÷', '*', '·', '/', ':', '=', '≠', '<', '>', '^', '±',
    '\r', '\r\n', '…', '־', 'א) ', ') ', '] ', ' %', ' °', 'מ־1', '1\r\n', ') ? + ',
    '?', '_', '□', 'x', 'a', 'ab', 'א', 'בְּ', "'", '%', '₪', '°', '°C', '²', '½', '√', '!', '|', '$',
    '.1', ',1', '1.', '1 ', '1+', '1-', '1/', '1:', '1 : ', '1%-', '1°C.', 'x+', '2x', '1(', ')1', '1 (', '1+1 (', '₪', '1 ₪', '₪1-', 'א)1 ', '= ? (1) ', '√(', 'ב-1', '1 x ',
  ]
  const texts = units.flatMap(u => {
    const run = u.repeat(Math.ceil(5000 / u.length))
    return [run, `1${run} + 1`, `1 + 1${run}`, `(${run}`]
  })
  texts.push('1' + '.1'.repeat(2500) + ' + 1', '1' + '.1'.repeat(2500) + '.', '1+(2)-'.repeat(900))
  for (const text of texts) {
    const started = performance.now()
    shown(text)
    assert.ok(performance.now() - started < 500, JSON.stringify(text.slice(0, 20)))
  }
})

test('the tab title uses isolate characters, not markup', () => {
  const a = make({ title: 'תרגיל 12 - 5' })
  for (const html of [assignment(a), result(a)]) assert.ok(html.includes(`<title>תרגיל ${iso('12 - 5')}</title>`))
})

test('the Telegram report isolates arithmetic and leaves the link alone', () => {
  const url = 'https://dana.example.com/a/1-2'
  const a = make({
    title: 'כותרת 1 + 1', subject: 'נושא 2 + 2',
    questions: [
      { type: 'single', q: 'שאלה 5 > 3', options: ['אפשרות 6 < 7', '-5'], correct: 0, points: 1 },
      { type: 'text', q: '20 : 4 + 3 = ?', answer: '1/2 + 3/4', points: 1 },
    ],
    answers: [1, 'תשובה 8 + 8'], results: [{ score: 0 }, { score: 0, feedback: 'משוב 9 + 9' }],
  })
  const text = telegramText('Dana', a, url).join('\n')
  for (const run of ['1 + 1', '2 + 2', '5 > 3', '6 < 7', '-5', '20 : 4 + 3 = ?', '1/2 + 3/4', '8 + 8', '9 + 9']) assert.ok(text.includes(iso(run)), run)
  assert.ok(text.split('\n').includes(url))
  assert.ok(!text.includes('<bdi'))
})

test('an expression cut by the Telegram slice keeps its marks in pairs', () => {
  const long = '1 + '.repeat(200) + '1'
  const a = make({ questions: [{ type: 'text', q: long, answer: long, points: 1 }], answers: [long] })
  const text = telegramText('Dana', a, 'https://dana.example.com/a/1').join('\n')
  const count = c => text.split(c).length - 1
  assert.equal(count('\u2066'), 3)
  assert.equal(count('\u2069'), 3)
  // The expression is judged whole, so a cut that ends on an operator is still isolated.
  assert.ok(text.includes(iso(long.slice(0, 300))))
})

test('an unreadable photo shows arithmetic in its question and feedback in the right order', () => {
  const a = make({
    score: null, questions: [{ type: 'photo', q: 'פתרו: 12 - 5 = ?', answer: 'a', points: 1 }],
    answers: ['📷 תמונה'], results: [{ score: null, unreadable: true, feedback: 'לא רואים את 20 - 8, צלמו שוב' }],
  })
  const html = result(a)
  assert.ok(html.includes(`<span class="bidi">פתרו: ${bdi('12 - 5 = ?')}</span>`))
  assert.ok(html.includes(`<p class="bidi">לא רואים את ${bdi('20 - 8')}, צלמו שוב</p>`))
  const lines = telegramText('Dana', a, 'https://dana.example.com/a/1').join('\n').split('\n')
  assert.ok(lines.includes('📷 שאלה 1 · צריך לצלם שוב'))
  assert.ok(lines.includes(`פתרו: ${iso('12 - 5 = ?')}`))
  assert.ok(lines.includes(`💬 לא רואים את ${iso('20 - 8')}, צלמו שוב`))
})

test('a reopened homework is filled in, escaped, with the sent text isolated only outside the textarea', () => {
  const answer = '12 - 5 ואז </textarea><b>'
  const html = assignment(make({ submitted_at: null, answers: [answer] }))
  assert.ok(html.includes(`maxlength="5000">${esc(answer)}</textarea>`))
  assert.ok(html.includes(`<p class="mine bidi">${bdi('12 - 5')} ואז &lt;/textarea&gt;&lt;b&gt;</p>`))
  assert.ok(!assignment(make({ submitted_at: null, answers: null })).includes('id="before0"'))
})

test('a late send is shown back, escaped and isolated', () => {
  const a = make({
    questions: [{ type: 'text', q: 'q', answer: 'a', points: 1 }, { type: 'multi', q: 'q', options: ['8 - 3', '<i>'], correct: [0], points: 1 }],
    answers: ['', []], results: [{ score: 0 }, { score: 0 }],
  })
  const html = result(a, ['12 - 5 ואז <b>', [0, 1]])
  assert.ok(html.includes('id="unsent">'))
  assert.ok(html.includes(`<p class="mine bidi">${bdi('12 - 5')} ואז &lt;b&gt;</p>`))
  assert.ok(html.includes(`<p class="mine bidi">${bdi('8 - 3')}, &lt;i&gt;</p>`))
  assert.ok(result(a, ['', []]).includes('<div id="written"></div>'))
  assert.ok(result(a).includes('id="unsent" hidden>'))
})
