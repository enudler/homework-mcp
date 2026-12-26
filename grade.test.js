import test from 'node:test'
import assert from 'node:assert/strict'
import { validateQuestions, gradeChoice, summarize, parseGrades, graderInput } from './grade.js'

const multi = { type: 'multi', q: 'x', options: ['a', 'b', 'c', 'd'], correct: [0, 2], points: 1 }

test('multi choice gives partial credit and punishes wrong picks', () => {
  assert.equal(gradeChoice(multi, [0, 2]), 1)
  assert.equal(gradeChoice(multi, [0]), 0.5)
  assert.equal(gradeChoice(multi, [0, 1]), 0)
  assert.equal(gradeChoice(multi, [0, 1, 2, 3]), 0)
  assert.equal(gradeChoice(multi, undefined), 0)
})

test('single choice: unanswered is wrong even when the right option is index 0', () => {
  const q = { type: 'single', options: ['a', 'b'], correct: 0 }
  assert.equal(gradeChoice(q, 0), 1)
  assert.equal(gradeChoice(q, null), 0)
})

test('summarize weighs points and leaves ungraded text out of the score', () => {
  const qs = [{ points: 1 }, { points: 3 }, { points: 2 }]
  assert.deepEqual(summarize(qs, [{ score: 1 }, { score: 0.5 }, { score: null }]), { score: 63, pending: 1 })
  assert.deepEqual(summarize([{ points: 1 }], [{ score: null }]), { score: null, pending: 1 })
})

test('validateQuestions rejects an out-of-range correct index', () => {
  assert.throws(() => validateQuestions([{ type: 'single', q: 'x', options: ['a', 'b'], correct: 2 }]), /question 1/)
  assert.throws(() => validateQuestions([{ type: 'text', q: 'x' }]), /model answer/)
  assert.equal(validateQuestions([{ type: 'multi', q: 'x', options: ['a', 'b'], correct: [1] }])[0].points, 1)
  for (const points of ['2', Infinity, 0, -1, NaN]) {
    assert.throws(() => validateQuestions([{ type: 'text', q: 'x', answer: 'y', points }]), /positive number/, String(points))
  }
})

test('validateQuestions refuses two options that look the same, naming both', () => {
  const same = [
    ['אבא', 'אמא', 'אבא'],
    ['big dog', 'cat', '  big   dog\n'],
    // The same letter with its two marks in either order.
    ['\u05d1\u05bc\u05b7', 'cat', '\u05d1\u05b7\u05bc'],
  ]
  const ok = { type: 'text', q: 'x', answer: 'y' }
  for (const options of same) {
    for (const [type, correct] of [['single', 1], ['multi', [1]]]) {
      assert.throws(() => validateQuestions([ok, { type, q: 'x', options, correct }]),
        { message: 'question 2: options 1 and 3 have the same text; every option must be different' })
    }
  }
})

test('validateQuestions keeps options that differ in case or niqqud, as they were written', () => {
  for (const options of [['A', 'a'], ['דָּג', 'דַּג'], [' a ', 'b']]) {
    assert.deepEqual(validateQuestions([{ type: 'single', q: 'x', options, correct: 0 }])[0].options, options)
  }
})

test('parseGrades reads JSON wrapped in prose, clamps, and ignores questions it was not asked about', () => {
  const got = parseGrades('Sure!\n```json\n[{"i":2,"score":1.4,"feedback":"יפה"},{"i":9,"score":1}]\n```', [2, 4])
  assert.deepEqual([...got], [[2, { score: 1, feedback: 'יפה' }]])
})

test('parseGrades takes unreadable for a photo only, and it wins over a score', () => {
  const reply = JSON.stringify([{ i: 0, unreadable: true, score: 1, feedback: 'f' }, { i: 1, unreadable: true }, { i: 2, unreadable: true, score: 0.5 }])
  assert.deepEqual([...parseGrades(reply, [0, 1, 2], [0])], [
    [0, { score: null, unreadable: true, feedback: 'f' }],
    [2, { score: 0.5, feedback: '' }],
  ])
})

const written = n => ({ type: 'text', q: `question ${n}`, answer: `model ${n}` })
const homework = (questions, answers, extra) => ({ subject: 's', intro: null, passage: null, questions, answers, ...extra })
// What goes over the wire: undefined fields are gone.
const sentFor = (a, idxs) => JSON.parse(JSON.stringify(graderInput(a, idxs)))

test('graderInput sends the intro and numbers the items as the pupil sees them', () => {
  const a = homework([written(1), written(2)], ['one', 'two'], { intro: 'עגלו למספר שלם', passage: 'made-up passage' })
  assert.deepEqual(sentFor(a, [1]), {
    subject: 's', intro: 'עגלו למספר שלם', passage: 'made-up passage',
    items: [{ i: 1, number: 2, question: 'question 2', model_answer: 'model 2', student_answer: 'two' }],
    context_only: [{ number: 1, question: 'question 1', student_answer: 'one' }],
  })
})

test('graderInput leaves out an empty intro, passage and context, and cuts a long intro', () => {
  const a = homework([written(1)], ['one'], { intro: '', passage: '' })
  assert.deepEqual(Object.keys(sentFor(a, [0])), ['subject', 'items'])
  assert.equal(sentFor({ ...a, intro: 'x'.repeat(3000) }, [0]).intro, 'x'.repeat(2000))
})

test('graderInput context gives chosen options as text and nothing about what is right', () => {
  const single = { type: 'single', q: 'single', options: ['first', 'second'], correct: 0, points: 1 }
  const multi = { type: 'multi', q: 'multi', options: ['a', 'b', 'c'], correct: [0], points: 1 }
  const photo = { type: 'photo', q: 'photo', answer: 'secret model', points: 1 }
  const questions = [single, multi, photo, written(4), single, multi, photo, written(8), written(9)]
  const answers = [1, [0, 2], '📷 תמונה', 'typed', null, [], '', '', 'item']
  assert.deepEqual(sentFor(homework(questions, answers), [8]).context_only, [
    { number: 1, question: 'single', student_answer: 'second' },
    { number: 2, question: 'multi', student_answer: 'a, c' },
    { number: 3, question: 'photo', student_answer: '(photo, not included)' },
    { number: 4, question: 'question 4', student_answer: 'typed' },
    { number: 5, question: 'single', student_answer: '' },
    { number: 6, question: 'multi', student_answer: '' },
    { number: 7, question: 'photo', student_answer: '' },
    { number: 8, question: 'question 8', student_answer: '' },
  ])
})

test('graderInput cuts long context text without breaking a character, and never cuts an item', () => {
  const long = { ...written(1), q: 'q'.repeat(301) }
  const emoji = `${'a'.repeat(299)}😀 and more`
  const a = homework([long, written(2)], [emoji, emoji], {})
  const [context] = sentFor(a, [1]).context_only
  assert.equal(context.question, `${'q'.repeat(300)}…`)
  assert.equal(context.student_answer, `${'a'.repeat(299)}\ufffd…`)
  assert.ok(context.student_answer.isWellFormed())
  assert.equal(sentFor(a, [1]).items[0].student_answer, emoji)
  assert.equal(sentFor(a, [0]).items[0].question, long.q)
})

test('graderInput keeps 30 context entries of a long homework: the first 5 and the nearest, in order', () => {
  const questions = Array.from({ length: 100 }, () => ({ type: 'text', q: 'ש'.repeat(1000), answer: 'y' }))
  const a = homework(questions, questions.map(() => 'ת'.repeat(5000)))
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const numbers = idxs => sentFor(a, idxs).context_only.map(c => c.number)
  assert.deepEqual(numbers([96, 97, 98, 99]), [...range(1, 5), ...range(72, 96)])
  // Items in the middle: ties go to the lower number.
  assert.deepEqual(numbers([49]), [...range(1, 5), ...range(37, 49), ...range(51, 62)])
  assert.ok(JSON.stringify(sentFor(a, [96, 97, 98, 99]).context_only).length < 25_000)
})

const allTypes = [
  { type: 'single', q: 'x', options: ['a', 'b'], correct: 0 },
  { type: 'multi', q: 'x', options: ['a', 'b'], correct: [1] },
  { type: 'text', q: 'x', answer: 'y' },
  { type: 'photo', q: 'x', answer: 'y' },
]
const explained = explanation => validateQuestions(allTypes.map(q => ({ ...q, explanation })))

test('every type of question keeps a trimmed explanation', () => {
  for (const q of explained('  כי ככה \n')) assert.equal(q.explanation, 'כי ככה', q.type)
  for (const q of explained(` ${'a'.repeat(600)} `)) assert.equal(q.explanation.length, 600, q.type)
})

test('a missing or blank explanation is left out of the question', () => {
  for (const explanation of [undefined, null, '', '  \n\t']) {
    for (const q of explained(explanation)) assert.ok(!('explanation' in q), `${q.type} ${JSON.stringify(explanation)}`)
  }
})

test('an explanation that is not text, or too long, is rejected', () => {
  for (const q of allTypes) {
    for (const explanation of [5, 0, false, {}, ['a']]) {
      assert.throws(() => validateQuestions([{ ...q, explanation }]), { message: 'question 1: explanation must be text' })
    }
    assert.throws(() => validateQuestions([{ ...q, explanation: 'a'.repeat(601) }]), { message: 'question 1: explanation must be at most 600 characters' })
  }
})
