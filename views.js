import { gradable, written } from './grade.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

// In a right-to-left paragraph the browser reorders "12 - 5" to "5 - 12", so arithmetic is isolated
// left to right. A part of an expression is never isolated (that moves it to the wrong side of the
// rest): when in doubt the text is left as it is. One pass over the text, no backtracking.
const TOKEN = new RegExp([
  '(?<num>\\d+(?:[.,]\\d+)*(?:%|°(?:[CF](?![A-Za-z]))?)?[¼-¾⅐-⅞]?|[¼-¾⅐-⅞])',
  '(?<sup>[²³¹⁰ⁱ⁴-ⁿ]+)',
  '(?<times>[xX](?=\\d))',
  "(?<word>[\\p{L}\\p{M}]+(?:(?<=[A-Za-z])['′]+)?)",
  '(?<gap>[ \\t\\u00a0]+)',
  '(?<blank>_+|□)',
  '(?<unit>₪)',
  '(?<root>[√∛∜])',
  '(?<open>[(\\[])',
  '(?<close>[)\\]])',
  '(?<op>[-+−–×÷*·∙⋅/=≠≈≤≥<>^±])',
  '(?<other>[\\s\\S])',
].join('|'), 'gu')

const MATH = new Set(['num', 'var', 'sup', 'blank', 'root', 'open', 'close', 'op', 'unit'])
const OPERAND = new Set(['num', 'var', 'blank'])
const ends = t => t && (OPERAND.has(t.type) || t.type === 'close' || t.type === 'sup' || t.type === 'unit')
// A lone number, or an unspaced date, time, fraction or range, stays as it is.
const PLAIN = /^(?:₪\s?)?\d+(?:(?:%|\s?₪|°[CF]?)?[-–/.:,](?:₪\s?)?\d+)*(?:%|\s?₪|°[CF]?)?$/

function tokenize(text) {
  const tokens = []
  for (const m of text.matchAll(TOKEN)) {
    let [type] = Object.entries(m.groups).find(([, v]) => v !== undefined)
    if (type === 'word' && /^[A-Za-zα-ωΑ-Ω]$/.test(m[0])) type = 'var'
    if (type === 'times') type = 'op'
    tokens.push({ type, text: m[0], at: m.index })
  }
  // The nearest token on each side that is not a space.
  let last
  for (const t of tokens) {
    t.prev = last
    if (t.type !== 'gap') last = t
  }
  last = undefined
  for (let i = tokens.length - 1; i >= 0; i--) {
    tokens[i].next = last
    if (tokens[i].type !== 'gap') last = tokens[i]
  }
  const glued = (a, b) => a && b && a.at + a.text.length === b.at
  const starts = t => t && (OPERAND.has(t.type) || t.type === 'open' || t.type === 'root')
  for (const t of tokens) {
    const { prev, next, text: s } = t
    // The bracket of a list label written against its number, "א)12", is not part of the run.
    if (s === ')' && glued(prev, t) && /^\p{Script=Hebrew}$/u.test(prev.text)) t.type = 'prefix'
    // "?" is a blank next to an operator ("= ?"), and otherwise the sentence's question mark.
    if (s === '?') {
      const afterWord = glued(prev, t) && (prev.type === 'word' || prev.type === 'var')
      const afterLabel = prev?.type === 'close' && !glued(prev, t) && next?.type === 'op' && starts(next.next)
      if (afterLabel || (!afterWord && !ends(prev) && (prev?.type === 'op' || prev?.type === 'open' || next?.type === 'op'))) t.type = 'blank'
    // ":" divides only when spaced alike on both sides, so "שאלה 3: 5 + 2" keeps its label outside.
    } else if (s === ':') {
      if (ends(prev) && glued(prev, t) === glued(t, next)) t.type = 'op'
    // "5 x 3" multiplies. "2x" is a variable.
    } else if ((s === 'x' || s === 'X') && ends(prev) && starts(next) && glued(prev, t) === glued(t, next)) {
      t.type = 'op'
    // The hyphen or maqaf in "ב-5" or "בְּ־5" joins a Hebrew prefix, it is not a minus.
    } else if (/^[-–־]$/.test(s) && glued(prev, t) && glued(t, next) && /[\p{Script=Hebrew}]$/u.test(prev.text)) {
      t.type = 'prefix'
    }
  }
  return tokens
}

// Whether what stands next to a run may belong to the same expression, so the run is only a part.
function joined(tokens, from, to) {
  return [[from, -1], [to, 1]].some(([i, step]) => {
    let j = i + step
    const spaced = tokens[j]?.type === 'gap'
    if (spaced) j += step
    const t = tokens[j]
    if (!t || t.text === '\n' || t.text === '\r' || t.type === 'prefix') return false
    // A Latin word ("sin x", "cm"), a detached unit ("5 %") or a sign that is not handled ("|", "→", "$").
    if (/^[A-Za-zα-ωΑ-Ω]{2}|^[A-Za-z]['′]|[\p{Sm}\p{Sc}\\%°]/u.test(t.text)) return true
    return !spaced && !(step < 0 ? /^[,;:"'״׳“”‘’„—…]$/ : /^[.,;:?!"'״׳“”‘’„—…]$/).test(t.text)
  })
}

// The [start, end) of the expression in tokens[from..to], or nothing when it must stay as it is.
function expression(text, tokens, from, to) {
  const bare = tokens.slice(from, to + 1).filter(t => t.type !== 'gap')
  const gluedAt = i => i > 0 && i < bare.length && bare[i - 1].at + bare[i - 1].text.length === bare[i].at
  // A list label such as "1) " is not part of what follows it.
  let first = OPERAND.has(bare[0].type) && bare[1]?.text === ')' && bare[2] && bare[2].at > bare[1].at + 1 ? 2 : 0
  let end = bare.length
  // The surrounding sentence's unmatched brackets stay outside. Any other unmatched one is doubt.
  const open = [], unmatched = new Set()
  for (let i = first; i < end; i++) {
    if (bare[i].type === 'open') open.push(i)
    else if (bare[i].type === 'close') {
      if (!open.length) unmatched.add(i)
      else if (bare[open.pop()].text !== (bare[i].text === ')' ? '(' : '[')) return
    }
  }
  for (const i of open) unmatched.add(i)
  while (first < end && bare[first].type === 'open' && unmatched.has(first)) first++
  while (first < end && bare[end - 1].type === 'close' && unmatched.has(end - 1)) end--
  for (const i of unmatched) if (i >= first && i < end) return

  let wanted = true, operator = false, operand = false
  for (let i = first; i < end; i++) {
    const t = bare[i], prev = bare[i - 1]
    if (t.type === 'op') {
      // A leading operator is a sign only when written against its number: "-5", not "- 5".
      if (wanted && (i === first || prev.type === 'open') && !(/^[-+−±]$/.test(t.text) && gluedAt(i + 1))) return
      wanted = operator = true
    } else if (t.type === 'root') {
      if (!wanted && !gluedAt(i)) return
      wanted = operator = true
    } else if (t.type === 'open') {
      if (!wanted) {
        if (!gluedAt(i)) return
        operator = true
      }
      wanted = true
    } else if (t.type === 'close' || t.type === 'sup') {
      if (wanted || (t.type === 'sup' && !gluedAt(i))) return
    } else if (t.type === 'unit') {
      // The shekel sign stands before or after its number: "₪5", "5 ₪", "? ₪".
      if (wanted && !OPERAND.has(bare[i + 1]?.type)) return
    } else {
      // Two operands in a row are one only as "2x" or "(x + 1)y". "2 1/2" is not handled.
      if (!wanted && !(t.type === 'var' && gluedAt(i) && (prev.type === 'num' || prev.type === 'close'))) return
      wanted = false
      operand = true
    }
  }
  // A trailing "=" asks for the result. Before a word it joins the expression to that word.
  if (wanted) {
    let after = tokens[to + 1]
    if (after?.type === 'gap') after = tokens[to + 2]
    if (bare[end - 1]?.text !== '=' || (after && /^[\p{L}\p{M}]/u.test(after.text))) return
  }
  if (!operand || !operator) return
  const start = bare[first].at, stop = bare[end - 1].at + bare[end - 1].text.length
  return PLAIN.test(text.slice(start, stop)) ? undefined : [start, stop]
}

// Where a spaced bracket opens a remark after a complete expression: an unmatched one, "12 - 5
// (בלי מחשבון)", or the points after an equation, "8 - 3 = ? (2)".
function remarks(tokens, from, to) {
  const open = []
  for (let i = from; i <= to; i++) {
    if (tokens[i].type === 'open') open.push(i)
    else if (tokens[i].type === 'close') open.pop()
  }
  const points = to - 2
  if (tokens[points]?.type === 'open' && tokens[to - 1].type === 'num' && tokens[to].type === 'close'
    && tokens.slice(from, points).some(t => t.text === '=')) open.push(points)
  return open.filter(i => i > from && tokens[i - 1].type === 'gap' && (ends(tokens[i].prev) || tokens[i].prev.text === '='))
}

function expressions(text) {
  const tokens = tokenize(text), found = []
  for (let i = 0; i < tokens.length; i++) {
    // A closing bracket and a space at the start is a list label ("א) ", "(א) "), not part of the run.
    if (!MATH.has(tokens[i].type) || (tokens[i].type === 'close' && tokens[i + 1]?.type === 'gap')) continue
    let to = i
    for (let j = i + 1; j < tokens.length && (MATH.has(tokens[j].type) || tokens[j].type === 'gap'); j++) {
      if (tokens[j].type !== 'gap') to = j
    }
    // A run ends before a remark, and the next one starts at its bracket.
    let from = i
    for (const next of [...remarks(tokens, i, to), to + 2]) {
      const end = next > to ? to : next - 2
      const range = !joined(tokens, from, end) && expression(text, tokens, from, end)
      if (range) found.push(range)
      from = next
    }
    i = to
  }
  return found
}

// Finds the expressions in the whole text, then keeps its first `max` characters, so a cut never
// changes what counts as an expression or leaves a mark open.
function isolate(value, open, close, encode, max = Infinity) {
  const text = String(value ?? '')
  let out = '', done = 0
  for (const [start, end] of expressions(text)) {
    if (start >= max) break
    out += encode(text.slice(done, start)) + open + encode(text.slice(start, Math.min(end, max))) + close
    done = Math.min(end, max)
  }
  return out + encode(text.slice(done, max))
}

// For HTML element content: isolates and escapes. Never for an attribute, <title> or <textarea>.
const show = s => isolate(s, '<bdi dir="ltr">', '</bdi>', esc)
// For plain text (tab title, Telegram): Unicode LRI ... PDI instead of markup. Does not escape.
const showPlain = (s, max) => isolate(s, '\u2066', '\u2069', t => t, max)

const day = ms => new Date(ms).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' })

const CSS = `
:root{--bg:#f6f3ec;--card:#fff;--ink:#1d2433;--soft:#5d6577;--line:#e2ddd2;--accent:#4a3fd0;--accent-soft:#eceaff;--ok:#15803d;--ok-soft:#e6f6ec;--mid:#b45309;--mid-soft:#fdf1dc;--bad:#b42318;--bad-soft:#fdecea}
*{box-sizing:border-box}
html{font-size:18px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;line-height:1.55}
main{max-width:46rem;margin:0 auto;padding:1rem 1rem 4rem}
h1{font-size:1.6rem;line-height:1.25;margin:0}
h2{font-size:1.05rem;color:var(--soft);margin:2rem 0 .6rem;font-weight:600}
p{margin:.4rem 0}
a{color:inherit}
.bidi{unicode-bidi:plaintext;text-align:start;white-space:pre-line}
/* A long blank or link wraps instead of making the page wider than a phone. */
body{overflow-wrap:anywhere}
.top{display:flex;align-items:center;justify-content:space-between;gap:.75rem;padding:.75rem 0 1rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:1rem 1.1rem;margin:.7rem 0}
a.card{display:flex;align-items:center;gap:.9rem;text-decoration:none}
a.card:hover,a.card:focus-visible{border-color:var(--accent)}
a.card .grow{flex:1;min-width:0}
a.card .title{font-weight:650}
.todo{border-inline-start:6px solid var(--accent)}
.meta{color:var(--soft);font-size:.85rem}
.chip{display:inline-block;background:var(--accent-soft);color:var(--accent);border-radius:99px;padding:.1rem .65rem;font-size:.8rem;font-weight:600}
.badge{flex:none;min-width:3.2rem;text-align:center;border-radius:12px;padding:.35rem .5rem;font-weight:700;font-variant-numeric:tabular-nums}
.ok{background:var(--ok-soft);color:var(--ok)}.mid{background:var(--mid-soft);color:var(--mid)}.bad{background:var(--bad-soft);color:var(--bad)}
.go{flex:none;color:var(--accent);font-weight:700}
button,.btn{font:inherit;font-weight:650;border:0;border-radius:12px;padding:.7rem 1.3rem;min-height:48px;cursor:pointer;background:var(--accent);color:#fff}
a.btn{display:inline-flex;align-items:center;text-decoration:none}
button.ghost{background:transparent;color:var(--accent);border:1.5px solid var(--accent)}
button.quiet{background:transparent;color:var(--soft);padding:.4rem .6rem;min-height:44px;font-weight:500}
button:disabled{opacity:.6;cursor:wait}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
input[type=password],textarea{font:inherit;font-size:1rem;width:100%;padding:.7rem .8rem;border:1.5px solid var(--line);border-radius:12px;background:#fff;color:inherit}
textarea{min-height:6.5rem;resize:vertical}
.q{break-inside:avoid}
.q legend,.q .qt{font-weight:650;padding:0;margin-bottom:.6rem;display:flex;gap:.5rem;width:100%}
.q legend{max-width:100%}
.q .n{flex:none;color:var(--accent)}
.q .qt .bidi{flex:1;min-width:0}
fieldset{border:0;margin:0;padding:0;min-width:0}
.opt{display:flex;align-items:center;gap:.7rem;border:1.5px solid var(--line);border-radius:12px;padding:.55rem .8rem;margin:.45rem 0;min-height:48px;cursor:pointer}
.opt:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
.opt input{flex:none;width:1.25rem;height:1.25rem;accent-color:var(--accent)}
.opt span{flex:1;min-width:0}
.opt.right{border-color:var(--ok);background:var(--ok-soft)}
.opt.wrong{border-color:var(--bad);background:var(--bad-soft)}
.hint{color:var(--soft);font-size:.85rem;margin:-.3rem 0 .5rem}
.slot{display:flex;gap:.6rem;padding:.25rem 0}.slot .meta{flex:none;width:6.2rem}
.slot .bidi,.score>div{min-width:0}
.shot{display:block;max-width:100%;border-radius:12px;margin:.6rem 0}
.shot[hidden]{display:none}
.photo .status{font-weight:600}
.photo[data-state=failed] .status,.photo[data-state=late] .status{color:var(--bad)}
.passage{background:#fffdf6;border:1px solid var(--line);border-radius:16px;padding:1rem 1.1rem;margin:.7rem 0}
/* A table too wide for the screen scrolls by itself; its words are not broken apart to fit. */
.scroll{overflow-x:auto;margin:.5rem 0}
table{width:100%;border-collapse:collapse}
th,td{border:1px solid var(--line);padding:.3rem .5rem;text-align:start;vertical-align:top;overflow-wrap:break-word}
.print-answer{display:none}
.actions{display:flex;flex-wrap:wrap;gap:.7rem;margin-top:1.2rem}
.score{display:flex;align-items:center;gap:1rem;margin:1rem 0}
.score .num{flex:none;font-size:2.6rem;font-weight:800;line-height:1;border-radius:20px;padding:.9rem 1.2rem;font-variant-numeric:tabular-nums}
.verdict{font-weight:700;margin-bottom:.4rem}
.verdict.ok,.verdict.mid,.verdict.bad{background:none}
.mine{background:var(--bg);border-radius:10px;padding:.5rem .7rem;margin:.4rem 0}
.why{overflow-wrap:anywhere}
.opt .bidi{min-width:0;overflow-wrap:anywhere}
.try-status{font-weight:600}
@media print{.practice,.try-status{display:none!important}.answer[hidden]{display:block!important}}
.err{color:var(--bad);font-weight:600}
.login{max-width:24rem;margin:12vh auto 0;text-align:center}
.login form{display:grid;gap:.8rem;margin-top:1.2rem}
.login input{text-align:center;font-size:1.3rem;letter-spacing:.15em}
@media (min-width:700px){main{padding-top:2rem}h1{font-size:1.9rem}}
@media print{
  html{font-size:13pt}body{background:#fff}main{max-width:none;padding:0}
  .noprint{display:none!important}
  .card,.passage{border:0;padding:0;margin:0 0 1.2rem}
  .opt{border:0;padding:0;min-height:0;margin:.2rem 0;background:none!important}
  textarea{border:1px solid #999;min-height:9rem}
  .name-line{display:block!important}
  .scroll{overflow:visible}th,td{border-color:#999;overflow-wrap:anywhere}
  /* A textarea prints at its box height and cuts long text, so a typed answer prints from a copy. */
  .typed textarea{display:none}
  .typed .print-answer{display:block;white-space:pre-wrap;border:1px solid #999;border-radius:12px;padding:.7rem .8rem}
  .q.typed{break-inside:auto}
}
.school summary{cursor:pointer;font-weight:650;min-height:44px;display:flex;align-items:center}
.school code{font:inherit;font-weight:700;font-size:1.15rem;user-select:all;-webkit-user-select:all}
.name-line{display:none;margin:.6rem 0 1rem}
`

const page = (title, body) => `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(showPlain(title))}</title><style>${CSS}</style></head>
<body><main>${body}</main></body></html>`

const tone = score => (score >= 85 ? 'ok' : score >= 60 ? 'mid' : 'bad')
// A score that will still change: some answers have no grade yet.
const provisional = a => a.score !== null && !!a.results?.some(r => r.score === null)

export const login = (name, isNew, error) => page(`העבודות של ${name}`, `
<div class="login">
  <h1>שלום ${esc(name)} 👋</h1>
  <p>${isNew ? 'בוחרים קוד סודי שקל לזכור (לפחות 6 תווים). זה יהיה קוד הכניסה מעכשיו.' : 'מה הקוד הסודי?'}</p>
  <form method="post" action="/login">
    <input type="password" name="code" aria-label="קוד סודי" required minlength="${isNew ? 6 : 4}" maxlength="64" autofocus
      autocomplete="${isNew ? 'new-password' : 'current-password'}">
    ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
    <button>${isNew ? 'שמירה וכניסה' : 'כניסה'}</button>
  </form>
</div>`)

// How long a locked sign-in still has to wait, said kindly.
export function waitMessage(ms) {
  const total = Math.ceil(ms / 60_000), h = Math.floor(total / 60), m = total % 60
  const hours = h && (h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`)
  const minutes = m && (m === 1 ? 'דקה' : m === 2 ? 'שתי דקות' : `${m} דקות`)
  // "and" is written onto a word, and with a hyphen before a digit.
  const time = hours && minutes ? `${hours} ו${/^\d/.test(minutes) ? '-' : ''}${minutes}` : hours || minutes
  return `עשינו כמה ניסיונות, ועכשיו זמן להפסקה קטנה 🙂 אפשר לנסות שוב בעוד ${time}. אם הקוד נשכח, אפשר לבקש עזרה מההורים.`
}

const SCHOOL_SITES = [['גלים', 'https://pro.galim.org.il/?lang=he'], ['אופק', 'https://myofek.cet.ac.il/he']]

const school = login => `
<h2>אתרי הלימוד</h2>
<div class="card school">
  <div class="actions" style="margin-top:0">${SCHOOL_SITES.map(([label, url]) => `<a class="btn" href="${url}" target="_blank" rel="noopener">${label} ←</a>`).join('')}</div>
  ${login ? `<details><summary>🔑 להציג את קוד המשתמש והסיסמה של משרד החינוך</summary>
  <p>קוד משתמש: <code dir="ltr">${esc(login.username)}</code></p>
  <p>סיסמה: <code dir="ltr">${esc(login.password)}</code></p></details>` : ''}
</div>`

export function home(name, rows, hasCalendar, login) {
  const todo = rows.filter(a => !a.submitted_at)
  const done = rows.filter(a => a.submitted_at)
  const row = a => `
<a class="card ${a.submitted_at ? '' : 'todo'}" href="/a/${a.id}">
  <span class="grow">
    <span class="title bidi">${show(a.title)}</span><br>
    <span class="chip">${show(a.subject)}</span>${!a.submitted_at && a.answers ? ' <span class="chip">נפתח שוב</span>' : ''}
    <span class="meta">${a.questions.length} שאלות · ${a.submitted_at ? `הוגש ${day(a.submitted_at)}` : `נוסף ${day(a.created_at)}`}</span>
  </span>
  ${!a.submitted_at ? '<span class="go">להתחיל ←</span>'
    : a.results?.some(r => r.unreadable) ? '<span class="badge mid">צריך לצלם שוב</span>'
    : a.score === null ? '<span class="badge mid">בבדיקה</span>'
    : provisional(a) ? `<span class="badge mid">${a.score}<br><small>לא סופי</small></span>` : `<span class="badge ${tone(a.score)}">${a.score}</span>`}
</a>`
  return page(`העבודות של ${name}`, `
<div class="top">
  <h1>שלום ${esc(name)} 👋</h1>
  <form method="post" action="/logout"><button class="quiet">יציאה</button></form>
</div>
${hasCalendar ? '<p><a class="btn read" href="/week">📅 המערכת השבועית שלי</a></p>' : ''}
<h2>משימות חדשות</h2>
${todo.length ? todo.map(row).join('') : '<div class="card meta">אין משימות חדשות כרגע 🎉</div>'}
${school(login)}
${done.length ? `<h2>מה שכבר הוגש</h2>${done.map(row).join('')}` : ''}`)
}

const weekday = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('he-IL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'numeric' })

export const week = (name, days) => page(`השבוע של ${name}`, `
<div class="top"><a href="/">→ לכל המשימות</a></div>
<h1>השבוע של ${esc(name)} 📅</h1>
${days.map((d, n) => {
  // The family calendar also holds the parents' appointments; kids see only its all-day notes.
  const items = d.items.filter(it => !(it.shared && it.time))
  return `<h2>${n === 0 ? 'היום · ' : ''}${weekday(d.date)}</h2>
<div class="card">${items.length ? items.map(it => `<div class="slot"><span class="meta" dir="ltr">${it.time ? `${esc(it.time)}–${esc(it.end)}` : 'כל היום'}</span><span>${esc(it.icon)}</span><span class="bidi">${esc(it.title)}</span></div>`).join('') : '<span class="meta">אין כלום ביומן 🎈</span>'}</div>`
}).join('')}`)

// A passage is plain text, so a table in it is recognised by its shape: two or more lines in a row
// with the same number of cells. Cells are separated by a tab, by "|", or by two or more spaces that
// do not merely follow the end of a sentence.
function cells(line) {
  const t = line.trim()
  let found
  // Only spaces are trimmed here: a leading tab is an empty first cell.
  if (line.includes('\t')) found = line.replace(/^ +| +$/g, '').split('\t')
  else if (t.length > 1 && t.startsWith('|') && t.endsWith('|')) found = t.slice(1, -1).split('|')
  else if (t.includes(' | ')) found = t.split(' | ')
  else found = t.split(/(?<![.!?:…]["'”’״)]?|\s)[ \u00a0]{2,}/)
  return t && found.length > 1 ? found.map(c => c.trim()) : null
}

// The Markdown line under a header row, "|---|:--:|".
const isRule = line => line?.includes('|') && /^\s*\|?(\s*:?-+:?\s*\|)+(\s*:?-+:?)?\s*$/.test(line)

function passageHtml(text) {
  const lines = String(text).split(/\r\n|\r|\n/)
  const out = []
  let plain = [], tables = 0
  const flush = () => {
    if (plain.some(l => l.trim())) out.push(`<div class="bidi">${show(plain.join('\n'))}</div>`)
    plain = []
  }
  for (let i = 0; i < lines.length;) {
    const rows = []
    let header = false, width, end = i
    for (; end < lines.length; end++) {
      if (rows.length === 1 && !header && isRule(lines[end])) {
        header = true
        continue
      }
      const row = cells(lines[end])
      if (!row || (width && row.length !== width)) break
      width = row.length
      rows.push(row)
    }
    // Indented prose has an empty first column, which leaves one column of text: not a table.
    const columns = rows.length > 1 ? rows[0].filter((_, c) => rows.some(r => r[c])).length : 0
    if (columns < 2) {
      plain.push(lines[i++])
      continue
    }
    flush()
    tables++
    const tr = (row, tag) => `<tr>${row.map(c => `<${tag} class="bidi">${show(c)}</${tag}>`).join('')}</tr>`
    out.push(`<div class="scroll"><table dir="auto">${rows.map((r, n) => tr(r, header && !n ? 'th' : 'td')).join('')}</table></div>`)
    i = end
  }
  flush()
  // Without a table the passage is one block of text, as it was.
  return tables ? `<div class="passage">${out.join('')}</div>` : `<div class="passage bidi">${show(text)}</div>`
}

const header = a => `
<div class="top noprint"><a href="/">→ לכל המשימות</a></div>
<span class="chip">${show(a.subject)}</span>
<h1 class="bidi">${show(a.title)}</h1>
<p class="name-line">שם: ____________________ &nbsp; תאריך: ____________</p>
${a.intro ? `<p class="bidi">${show(a.intro)}</p>` : ''}
${a.source_url ? `<p><a class="btn read" href="${esc(a.source_url)}" target="_blank" rel="noopener">📖 לקריאת הטקסט</a></p>` : ''}
${a.passage ? passageHtml(a.passage) : ''}`

const qtext = (q, i, tag, attrs = '') => `<${tag}${attrs} class="qt"><span class="n">${i + 1}.</span><span class="bidi">${show(q.q)}</span></${tag}>`

// One photo answer: the chosen file is shrunk and saved on the server at once.
const photoSlot = (a, i, { src, saved, busy, reload, status = saved ? 'התמונה נשמרה' : '' }) => `<div class="photo" data-url="/a/${a.id}/photo/${i}" data-busy="${busy}"${saved ? ' data-state="saved"' : ''}${reload ? ' data-reload' : ''}>
<input type="file" id="p${i}" accept="image/*" class="noprint">
<p class="status noprint" role="status">${status}</p>
<button type="button" class="ghost noprint" hidden>לנסות שוב</button>
<img class="shot" alt="" ${src ? `src="/a/${a.id}/photo/${i}" onerror="this.hidden=true"` : 'hidden'}>
</div>`

// Children use old tablets: a browser function that may be missing has a fallback, or ends in the Hebrew message.
const PHOTO_SCRIPT = `
const photoSlots = [...document.querySelectorAll('.photo')]
const unsent = s => s.dataset.state === 'sending' || s.dataset.state === 'failed'
let reloadWanted = false
// A reload would drop what another slot is sending or keeps for a retry, so the last one to finish reloads.
const reloadWhenIdle = () => { if (reloadWanted && !photoSlots.some(unsent)) location.reload() }
const post = (url, options) => {
  if (typeof AbortSignal === 'function' && AbortSignal.timeout) return fetch(url, Object.assign(options, { signal: AbortSignal.timeout(90000) }))
  return new Promise((resolve, reject) => {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    // Rejects by itself too: without AbortController, or where fetch ignores the signal.
    const timer = setTimeout(() => { if (ctl) ctl.abort(); reject() }, 90000)
    fetch(url, ctl ? Object.assign(options, { signal: ctl.signal }) : options)
      .then(r => { clearTimeout(timer); resolve(r) }, e => { clearTimeout(timer); reject(e) })
  })
}
const decode = file => typeof createImageBitmap === 'function' ? createImageBitmap(file) : new Promise((resolve, reject) => {
  const reader = new FileReader(), picture = new Image()
  picture.onload = () => resolve(picture)
  picture.onerror = reader.onerror = reject
  reader.onload = () => { picture.src = reader.result }
  reader.readAsDataURL(file)
})
const jpeg = c => new Promise((resolve, reject) => {
  if (c.toBlob) return c.toBlob(b => (b ? resolve(b) : reject()), 'image/jpeg', 0.8)
  const bytes = atob(c.toDataURL('image/jpeg', 0.8).split(',')[1])
  resolve(new Blob([Uint8Array.from(bytes, ch => ch.charCodeAt(0))], { type: 'image/jpeg' }))
})
for (const slot of photoSlots) {
  const inp = slot.querySelector('input'), status = slot.querySelector('.status'), retry = slot.querySelector('button'), img = slot.querySelector('img')
  let blob
  const show = (state, text) => {
    slot.dataset.state = state
    status.textContent = text
    retry.hidden = state !== 'failed'
    // A saved retake may wait here for the reload, and takes no other photo.
    inp.disabled = state === 'sending' || state === 'late' || (state === 'saved' && 'reload' in slot.dataset)
  }
  const upload = async () => {
    show('sending', slot.dataset.busy)
    let code
    try {
      // Older browsers leave the session cookie out unless asked to send it.
      code = (await post(slot.dataset.url, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob, credentials: 'same-origin' })).status
    } catch (e) {}
    // Only 204 is success: an expired session redirects to the login page, which answers 200.
    if (code !== 204 && code !== 409) return show('failed', 'התמונה לא נשמרה. אפשר לנסות שוב, ואם זה לא עוזר, לרענן את הדף.')
    // Sent from another device meanwhile: a reload would drop the only copy on this page.
    if (code === 409 && !('reload' in slot.dataset)) return show('late', 'שיעורי הבית כבר הוגשו והתמונה הזאת לא נשמרה. אפשר לרענן את הדף כדי לראות מה הוגש.')
    show('saved', 'התמונה נשמרה')
    if (code === 409 || 'reload' in slot.dataset) reloadWanted = true
    reloadWhenIdle()
  }
  retry.addEventListener('click', upload)
  inp.addEventListener('change', async () => {
    if (!inp.files[0]) return
    const before = [slot.dataset.state || '', status.textContent]
    // Already busy while the file is shrunk, so the homework cannot be sent without it.
    show('sending', slot.dataset.busy)
    try {
      const bmp = await decode(inp.files[0]), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
      const c = Object.assign(document.createElement('canvas'), { width: bmp.width * k, height: bmp.height * k })
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height)
      const shrunk = await jpeg(c)
      img.src = c.toDataURL('image/jpeg', 0.8)
      img.hidden = false
      blob = shrunk
    } catch (e) {
      show(before[0], 'לא הצלחנו לקרוא את התמונה, אפשר לנסות לצלם שוב')
      retry.hidden = before[0] !== 'failed'
      return
    }
    await upload()
  })
}`

export function assignment(a, saved = []) {
  const question = (q, i) => {
    // Set only on a reopened homework: what was sent before.
    const old = a.answers?.[i]
    if (q.type === 'text') {
      return `<div class="card q">${qtext(q, i, 'label', ` for="q${i}"`)}<textarea id="q${i}" name="q${i}" dir="auto" maxlength="5000">${esc(old)}</textarea><div class="print-answer bidi"></div>${old ? `
<div class="noprint" id="before${i}" hidden><p class="meta">מה שהוגש קודם:</p><p class="mine bidi">${show(old)}</p><button type="button" class="ghost">להשתמש בזה</button></div>` : ''}</div>`
    }
    if (q.type === 'photo') {
      const stored = saved.includes(i), purged = !stored && !!old
      return `<div class="card q">${qtext(q, i, 'label', ` for="p${i}"`)}<p class="hint">פותרים במחברת, מצלמים ומעלים את התמונה</p>
${photoSlot(a, i, { src: stored, saved: stored || purged, busy: 'שולחים את התמונה…', status: purged ? 'התמונה כבר נשלחה. אפשר לצלם חדשה.' : undefined })}</div>`
    }
    const kind = q.type === 'single' ? 'radio' : 'checkbox'
    const picked = new Set([].concat(old ?? []))
    return `<div class="card q"><fieldset>${qtext(q, i, 'legend')}
${q.type === 'multi' ? '<p class="hint">אפשר לסמן יותר מתשובה אחת</p>' : ''}
${q.options.map((o, j) => `<label class="opt"><input type="${kind}" name="q${i}" value="${j}"${picked.has(j) ? ' checked' : ''}><span class="bidi">${show(o)}</span></label>`).join('')}
</fieldset></div>`
  }
  return page(a.title, `${header(a)}
<form method="post" id="f">
${a.questions.map(question).join('')}
<div class="actions noprint">
  <button id="send">הגשה</button>
  <button type="button" class="ghost" onclick="print()">🖨 הדפסה</button>
</div>
</form>
<script>
const f = document.getElementById('f'), key = 'draft:${a.id}', total = ${a.questions.length}
const names = () => new Set([...new FormData(f)].filter(([, v]) => v.trim()).map(([k]) => k))
// Set only on a reopened page: marks a draft with the sent version it was saved over.
const mark = ${scriptJson(a.answers ? [['_sent', JSON.stringify(a.answers)]] : [])}
function printCopy(box) {
  box.nextElementSibling.textContent = box.value
  box.parentNode.classList.toggle('typed', !!box.value.trim())
}
try {
  const draft = JSON.parse(localStorage.getItem(key) || '[]')
  // Saved on this reopened page: put it back exactly, unchecked options and erased text included.
  const exact = draft.some(([k, v]) => mark.length && k === mark[0][0] && v === mark[0][1])
  if (exact) {
    for (let i = 0; i < total; i++) {
      for (const el of f.querySelectorAll('[name="q' + i + '"]')) {
        if (el.type === 'radio' || el.type === 'checkbox') el.checked = draft.some(([k, v]) => k === el.name && v === el.value)
      }
    }
  }
  for (const [k, v] of draft) {
    const fields = [...f.querySelectorAll('[name="' + k + '"]')]
    // Otherwise a choice that was sent before stays: adding the draft's checks would mix the two.
    const sentChoice = fields.some(el => el.defaultChecked)
    for (const el of fields) {
      if (el.type === 'radio' || el.type === 'checkbox') { if (!exact && !sentChoice && el.value === v) el.checked = true } else if (v || exact) {
        el.value = v
        // Another text was sent before: show it too, so neither is lost without a word.
        const box = document.getElementById('before' + k.slice(1))
        if (box && el.defaultValue && v.replace(/\\r\\n?/g, '\\n').trim() !== el.defaultValue.replace(/\\r\\n?/g, '\\n').trim()) {
          box.hidden = false
          box.querySelector('button').addEventListener('click', () => {
            if (!confirm('להחליף את מה שכתוב עכשיו במה שהוגש קודם?')) return
            el.value = el.defaultValue
            printCopy(el)
            box.hidden = true
            save()
          })
        }
      }
    }
  }
} catch (e) {}
// Each typed answer is copied next to its box, for printing.
for (const box of f.querySelectorAll('textarea')) {
  box.addEventListener('input', () => printCopy(box))
  printCopy(box)
}
const save = () => localStorage.setItem(key, JSON.stringify([...new FormData(f), ...mark]))
f.addEventListener('input', save)
${PHOTO_SCRIPT}
f.addEventListener('submit', e => {
  if (photoSlots.some(unsent)) {
    e.preventDefault()
    return alert('יש תמונה שעוד לא נשמרה. כדאי לחכות רגע, או ללחוץ על "לנסות שוב".')
  }
  // The draft holds what is sent, so the result page can tell whether it arrived.
  try { save() } catch (e) {}
  const left = total - names().size - photoSlots.filter(s => s.dataset.state === 'saved').length
  const msg = (left ? 'נשארו ' + left + ' שאלות בלי תשובה. ' : '') + 'להגיש? אחרי ההגשה אי אפשר לשנות.'
  if (!confirm(msg)) return e.preventDefault()
  const b = document.getElementById('send'); b.disabled = true; b.textContent = 'בודקים את התשובות…'
})
</script>`)
}

// A second try at a missed choice question, for practice: checked on the page, nothing is sent or stored.
// The answer is visible until this script hides it, so it is never lost. ES5, for the children's old tablets.
const PRACTICE_SCRIPT = `
;[].forEach.call(document.querySelectorAll('.practice'), function (box) {
  var card = box.parentNode, status = card.querySelector('.try-status'), answer = card.querySelector('.answer')
  function show(text) {
    box.hidden = true
    answer.hidden = false
    status.textContent = text
    answer.focus()
  }
  box.querySelector('.check').addEventListener('click', function () {
    var picked = [].filter.call(box.querySelectorAll('input'), function (el) { return el.checked })
      .map(function (el) { return el.value }).join()
    if (!picked) status.textContent = 'קודם בוחרים תשובה'
    else if (picked === box.getAttribute('data-right')) show('✓ נכון! (בתרגול)')
    else status.textContent = '✗ עוד לא. אפשר לנסות שוב, או להראות את התשובה'
  })
  box.querySelector('.reveal').addEventListener('click', function () { show('') })
  box.addEventListener('change', function () { status.textContent = '' })
  answer.hidden = true
  box.hidden = false
})`

// The answer (the marked options and the explanation) wrapped so that the script can hold it back.
function practice(q, i, picked, answer) {
  const kind = q.type === 'single' ? 'radio' : 'checkbox'
  const right = [q.correct].flat().sort((x, y) => x - y)
  return `<div class="practice" data-right="${right.join()}" hidden>
<fieldset><legend>אפשר לנסות שוב. זה רק לתרגול, הציון לא משתנה</legend>
${q.type === 'multi' ? '<p class="hint">אפשר לסמן יותר מתשובה אחת</p>' : ''}
${q.options.map((o, j) => `<label class="opt"><input type="${kind}" name="try${i}" value="${j}" autocomplete="off"><span class="bidi">${show(o)}</span>${picked.has(j) ? '<span class="meta" style="flex:none">הבחירה הקודמת</span>' : ''}</label>`).join('')}
</fieldset>
<div class="actions">
  <button type="button" class="check">בדיקה</button>
  <button type="button" class="ghost reveal">להראות את התשובה</button>
</div>
</div>
<p class="try-status" role="status"></p>
<div class="answer" tabindex="-1">${answer}</div>`
}

const verdict = s => s === null ? ['mid', '⏳ ממתין לבדיקה'] : s === 1 ? ['ok', '✓ נכון'] : s === 0 ? ['bad', '✗ לא נכון'] : ['mid', '◐ נכון חלקית']

// posted: the answers of a send that found the homework already submitted.
export function result(a, posted) {
  const late = posted ? lateAnswers(a, posted) : ''
  let practising = false
  const question = (q, i) => {
    const r = a.results[i], ans = a.answers[i]
    const [cls, label] = r.unreadable ? ['mid', '📷 צריך לצלם שוב'] : verdict(r.score)
    // A parent's correction replaces what explained the old score: the grader's feedback and the answer key.
    const fix = r.correction
    let body, picked
    if (r.unreadable) {
      body = `${r.feedback ? `<p class="bidi">${show(r.feedback)}</p>` : ''}
${photoSlot(a, i, { src: true, busy: 'בודקים את התמונה…', reload: true })}`
    } else if (q.type === 'text' || q.type === 'photo') {
      body = `${q.type === 'photo' && ans ? `<img class="shot" alt="" src="/a/${a.id}/photo/${i}" onerror="this.hidden=true">` : `<div class="mine bidi">${ans ? show(ans) : '<span class="meta">לא נכתבה תשובה</span>'}</div>`}
${r.feedback && !fix ? `<p class="bidi">${show(r.feedback)}</p>` : ''}
${r.score !== null && r.score < 1 ? `<p class="meta">תשובה לדוגמה:</p><p class="bidi">${show(q.answer)}</p>` : ''}`
    } else {
      picked = new Set(q.type === 'single' ? [ans] : ans)
      const right = new Set(fix ? [] : q.type === 'single' ? [q.correct] : q.correct)
      body = q.options.map((o, j) => {
        const state = right.has(j) ? 'right' : picked.has(j) && !fix ? 'wrong' : ''
        const note = [picked.has(j) && 'הבחירה שלך', right.has(j) && 'התשובה הנכונה'].filter(Boolean).join(' · ')
        return `<div class="opt ${state}"><span class="bidi">${show(o)}</span>${note ? `<span class="meta" style="flex:none">${note}</span>` : ''}</div>`
      }).join('')
    }
    const corrected = fix ? `<p class="meta">✏️ הורה תיקן את הציון</p>${fix.note ? `<p class="bidi">${show(fix.note)}</p>` : ''}` : ''
    // Not while a grade can still change (a photo may yet be retaken), and not after a correction, which may
    // be of a wrong answer key that the explanation repeats.
    const why = q.explanation && !fix && r.score !== null ? `<p class="meta">הסבר:</p><p class="bidi why">${show(q.explanation)}</p>` : ''
    let answer = body + why
    if (!written(q) && !fix && r.score < 1) {
      practising = true
      answer = practice(q, i, picked, answer)
    }
    return `<div class="card q">${qtext(q, i, 'div')}<div class="verdict ${cls}">${label}</div>${corrected}${answer}</div>`
  }
  const waiting = a.results.filter(gradable).length
  const unreadable = a.results.filter(r => r.unreadable).length
  const retakeOnly = unreadable && !waiting
  const partial = provisional(a)
  const cards = a.questions.map(question).join('')
  return page(a.title, `${header(a)}
<div class="score">
  ${a.score === null ? `<span class="num mid">${retakeOnly ? '📷' : '⏳'}</span>` : `<span class="num ${partial ? 'mid' : tone(a.score)}">${a.score}</span>`}
  <div><strong>${partial ? 'ציון זמני · לא סופי' : a.score !== null ? 'הציון שלך' : retakeOnly ? 'צריך לצלם שוב' : 'התשובות בבדיקה'}</strong><br>
  <span class="meta">הוגש ${day(a.submitted_at)}${waiting && a.score !== null ? ` · ${waiting} שאלות עוד בבדיקה, הציון יתעדכן` : ''}${unreadable ? ' · הציון לא סופי · צריך לצלם שוב' : ''}</span></div>
</div>
<div class="card noprint" id="unsent"${posted ? '' : ' hidden'}>
<p class="err" role="alert">שיעורי הבית כבר הוגשו, ומה שנכתב כאן לא נשלח. <span id="kept"></span> אפשר לבקש מהורה לפתוח את העבודה מחדש.</p>
<div id="written">${late}</div>
</div>
${cards}
<div class="actions noprint"><button type="button" class="ghost" onclick="print()">🖨 הדפסה</button></div>
<script>${draftScript(a, !!late)}${unreadable ? PHOTO_SCRIPT : ''}</script>${practising ? `\n<script>${PRACTICE_SCRIPT}</script>` : ''}`)
}

// JSON inside <script>: "</script>" in an answer must not end the script.
const scriptJson = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

// What a send that came too late held. The photos are not part of it.
const lateAnswers = (a, posted) => a.questions.map((q, i) => {
  if (q.type === 'photo') return ''
  const text = q.type === 'text' ? show(posted[i]) : [].concat(posted[i] ?? []).map(j => show(q.options[j])).join(', ')
  return text ? `<p class="meta">שאלה ${i + 1}</p><p class="mine bidi">${text}</p>` : ''
}).join('')

// The draft on this device is removed only when it holds nothing that was not sent. Otherwise it is
// kept and shown.
function draftScript(a, filled) {
  const asked = {}, sent = []
  a.questions.forEach((q, i) => {
    if (q.type === 'photo') return
    asked[`q${i}`] = [i + 1, q.options ? q.options.map(o => showPlain(o)) : null]
    for (const v of [].concat(a.answers[i] ?? [])) sent.push([`q${i}`, String(v)])
  })
  return `
{
try {
  const key = 'draft:${a.id}', asked = ${scriptJson(asked)}
  const clean = pairs => pairs.filter(p => asked[p[0]] && typeof p[1] === 'string')
    .map(p => [p[0], p[1].replace(/\\r\\n?/g, '\\n').trim()]).filter(p => p[1])
  const same = pairs => JSON.stringify(pairs.map(p => JSON.stringify(p)).sort())
  const draft = clean(JSON.parse(localStorage.getItem(key) || '[]'))
  if (!draft.length || same(draft) === same(clean(${scriptJson(sent)}))) localStorage.removeItem(key)
  else {
    document.getElementById('unsent').hidden = false
    document.getElementById('kept').textContent = 'הוא נשמר במכשיר הזה.'
    const add = (cls, text) => document.getElementById('written').appendChild(Object.assign(document.createElement('p'), { className: cls, textContent: text }))
    if (!${filled}) {
      for (const name in asked) {
        const number = asked[name][0], options = asked[name][1]
        const values = draft.filter(p => p[0] === name).map(p => (options ? options[p[1]] : p[1]))
        if (!values.length) continue
        add('meta', 'שאלה ' + number)
        add('mine bidi', values.join(', '))
      }
    }
  }
} catch (e) {}
}
`
}

// Returns one or more messages, each under Telegram's 4096-character limit.
export function telegramText(name, a, url) {
  const num = n => +n.toFixed(2)
  const pick = (q, v) => [].concat(v ?? []).map(j => q.options[j]).join(', ') || '—'
  let earned = 0, total = 0, pending = 0, unreadable = 0
  const blocks = a.questions.map((q, i) => {
    const { score: s, feedback, unreadable: retake } = a.results[i]
    if (retake) unreadable++
    else if (s === null) pending++
    else { earned += s * q.points; total += q.points }
    const mark = retake ? '📷' : s === null ? '⏳' : s === 1 ? '✅' : s === 0 ? '❌' : '🟡'
    const got = retake ? 'צריך לצלם שוב' : s === null ? 'עוד לא נבדק' : `${num(s * q.points)} מתוך ${q.points} נק'`
    const lines = [`${mark} שאלה ${i + 1} · ${got}`, showPlain(q.q, 150)]
    lines.push(`✍️ התשובה שניתנה: ${showPlain(q.options ? pick(q, a.answers[i]) : a.answers[i] || '—', 300)}`)
    if (s !== 1) lines.push(`🎯 התשובה הנכונה: ${showPlain(q.options ? pick(q, q.correct) : q.answer, 300)}`)
    if (feedback) lines.push(`💬 ${showPlain(feedback)}`)
    return lines.join('\n')
  })
  const open = [unreadable && `צריך לצלם שוב: ${unreadable}`, pending && `${pending} שאלות עוד לא נבדקו`].filter(Boolean).join(', ')
  const head = [
    `📝 ${name} · הוגש: ${showPlain(a.title)} (${showPlain(a.subject)})`,
    `ציון: ${a.score ?? '—'}${open ? ` (${unreadable ? 'לא סופי' : 'זמני'}, ${open})` : ''}`,
    total ? `חישוב: ${num(earned)} נקודות מתוך ${num(total)} = ${a.score}%` : '',
    'בחירה מרובה: כל בחירה נכונה מוסיפה וכל בחירה שגויה מורידה. שאלה פתוחה או תמונה: הבודק נותן 0, חצי או מלא. תמונה שאי אפשר לקרוא לא מקבלת ניקוד ומצלמים אותה שוב.',
    url,
  ].filter(Boolean).join('\n')
  const out = [head]
  for (const b of blocks) {
    if (out.at(-1).length + b.length + 2 > 4000) out.push(b)
    else out[out.length - 1] += '\n\n' + b
  }
  return out
}
