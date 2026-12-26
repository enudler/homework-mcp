const TYPES = ['single', 'multi', 'text', 'photo']
export const written = q => q.type === 'text' || q.type === 'photo'

export function validateQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) throw new Error('questions must be a non-empty array')
  return questions.map((q, n) => {
    const fail = msg => { throw new Error(`question ${n + 1}: ${msg}`) }
    if (!TYPES.includes(q?.type)) fail(`type must be one of ${TYPES.join(', ')}`)
    if (typeof q.q !== 'string' || !q.q.trim()) fail('q (the question text) is required')
    const points = q.points ?? 1
    if (typeof points !== 'number' || !Number.isFinite(points) || points <= 0) fail('points must be a positive number')
    if (q.explanation != null && typeof q.explanation !== 'string') fail('explanation must be text')
    const explanation = q.explanation?.trim()
    if (explanation?.length > 600) fail('explanation must be at most 600 characters')
    // Left out when there is none, so old and new questions without one look alike.
    const why = explanation ? { explanation } : {}
    if (written(q)) {
      if (typeof q.answer !== 'string' || !q.answer.trim()) fail('answer (model answer) is required for text and photo questions')
      return { type: q.type, q: q.q, answer: q.answer, points, ...why }
    }
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.some(o => typeof o !== 'string' || !o.trim())) {
      fail('options must be at least 2 non-empty strings')
    }
    // Texts that look the same on the page are the same. Case and niqqud stay: either can be the point of a question.
    const seen = new Map()
    q.options.forEach((o, j) => {
      const shown = o.normalize('NFC').trim().replace(/\s+/g, ' ')
      if (seen.has(shown)) fail(`options ${seen.get(shown) + 1} and ${j + 1} have the same text; every option must be different`)
      seen.set(shown, j)
    })
    const inRange = i => Number.isInteger(i) && i >= 0 && i < q.options.length
    if (q.type === 'single') {
      if (!inRange(q.correct)) fail('correct must be the 0-based index of the right option')
      return { type: 'single', q: q.q, options: q.options, correct: q.correct, points, ...why }
    }
    if (!Array.isArray(q.correct) || !q.correct.length || !q.correct.every(inRange) || new Set(q.correct).size !== q.correct.length) {
      fail('correct must be a non-empty array of distinct 0-based option indexes')
    }
    return { type: 'multi', q: q.q, options: q.options, correct: q.correct, points, ...why }
  })
}

export function gradeChoice(q, answer) {
  if (q.type === 'single') return answer === q.correct ? 1 : 0
  const picked = new Set(answer ?? [])
  const hits = q.correct.filter(i => picked.has(i)).length
  const wrong = picked.size - hits
  return Math.max(0, (hits - wrong) / q.correct.length)
}

// Waiting for the grader. An unreadable photo has no score either, but waits for the child to retake it.
export const gradable = r => r.score === null && !r.unreadable

// Score is 0-100 over the questions graded so far; pending counts answers still without a score.
export function summarize(questions, results) {
  let earned = 0, total = 0, pending = 0
  questions.forEach((q, i) => {
    const s = results[i].score
    if (s === null) return pending++
    earned += s * q.points
    total += q.points
  })
  return { score: total ? Math.round((earned / total) * 100) : null, pending }
}

const INTRO_MAX = 2000
// Bounds on context_only, so that a request stays about the same size however long the homework is.
const CONTEXT_TEXT_MAX = 300
const CONTEXT_MAX = 30
// Opening questions are the ones usually referred back to.
const CONTEXT_OPENING = 5

const cut = (s, max) => s.length > max ? `${s.slice(0, max).toWellFormed()}…` : s

// The child's answer as they saw it: option texts rather than indexes.
function shownAnswer(q, answer) {
  if (q.type === 'text') return answer ?? ''
  if (q.type === 'photo') return answer ? '(photo, not included)' : ''
  return [answer ?? []].flat().map(j => q.options[j]).join(', ')
}

// The grader's JSON input for the questions at idxs. The other questions go along only so that an
// item which refers to one can be understood: no model answer, correct option or score.
export function graderInput(a, idxs) {
  const items = idxs.map(i => ({ i, number: i + 1, question: a.questions[i].q, model_answer: a.questions[i].answer, student_answer: a.answers[i] }))
  let others = a.questions.flatMap((_, i) => (idxs.includes(i) ? [] : [i]))
  if (others.length > CONTEXT_MAX) {
    const distance = i => Math.min(...idxs.map(j => Math.abs(i - j)))
    const nearest = others.slice(CONTEXT_OPENING).sort((x, y) => distance(x) - distance(y) || x - y)
    others = [...others.slice(0, CONTEXT_OPENING), ...nearest.slice(0, CONTEXT_MAX - CONTEXT_OPENING)].sort((x, y) => x - y)
  }
  const context = others.map(i => ({
    number: i + 1,
    question: cut(a.questions[i].q, CONTEXT_TEXT_MAX),
    student_answer: cut(shownAnswer(a.questions[i], a.answers[i]), CONTEXT_TEXT_MAX),
  }))
  return {
    subject: a.subject,
    intro: a.intro ? a.intro.slice(0, INTRO_MAX).toWellFormed() : undefined,
    passage: a.passage || undefined,
    items,
    context_only: context.length ? context : undefined,
  }
}

export function parseGrades(text, idxs, photoIdxs = []) {
  const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1))
  const out = new Map()
  for (const g of arr) {
    if (!idxs.includes(g?.i)) continue
    const feedback = String(g.feedback ?? '').slice(0, 600)
    if (g.unreadable === true && photoIdxs.includes(g.i)) {
      out.set(g.i, { score: null, unreadable: true, feedback })
    } else if (typeof g.score === 'number' && !Number.isNaN(g.score)) {
      out.set(g.i, { score: Math.min(1, Math.max(0, g.score)), feedback })
    }
  }
  return out
}
