import test from 'node:test'
import assert from 'node:assert/strict'
import { validateQuestions, gradeChoice, summarize, parseGrades } from './grade.js'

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
