import { gradable } from './grade.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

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
.q .n{flex:none;color:var(--accent)}
.q .qt .bidi{flex:1;min-width:0}
fieldset{border:0;margin:0;padding:0;min-width:0}
.opt{display:flex;align-items:center;gap:.7rem;border:1.5px solid var(--line);border-radius:12px;padding:.55rem .8rem;margin:.45rem 0;min-height:48px;cursor:pointer}
.opt:has(input:checked){border-color:var(--accent);background:var(--accent-soft)}
.opt input{flex:none;width:1.25rem;height:1.25rem;accent-color:var(--accent)}
.opt span{flex:1}
.opt.right{border-color:var(--ok);background:var(--ok-soft)}
.opt.wrong{border-color:var(--bad);background:var(--bad-soft)}
.hint{color:var(--soft);font-size:.85rem;margin:-.3rem 0 .5rem}
.slot{display:flex;gap:.6rem;padding:.25rem 0}.slot .meta{flex:none;width:6.2rem}
.shot{display:block;max-width:100%;border-radius:12px;margin:.6rem 0}
.shot[hidden]{display:none}
.photo .status{font-weight:600}
.photo[data-state=failed] .status{color:var(--bad)}
.passage{background:#fffdf6;border:1px solid var(--line);border-radius:16px;padding:1rem 1.1rem;margin:.7rem 0}
.actions{display:flex;flex-wrap:wrap;gap:.7rem;margin-top:1.2rem}
.score{display:flex;align-items:center;gap:1rem;margin:1rem 0}
.score .num{font-size:2.6rem;font-weight:800;line-height:1;border-radius:20px;padding:.9rem 1.2rem;font-variant-numeric:tabular-nums}
.verdict{font-weight:700;margin-bottom:.4rem}
.verdict.ok,.verdict.mid,.verdict.bad{background:none}
.mine{background:var(--bg);border-radius:10px;padding:.5rem .7rem;margin:.4rem 0}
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
}
.school summary{cursor:pointer;font-weight:650;min-height:44px;display:flex;align-items:center}
.school code{font:inherit;font-weight:700;font-size:1.15rem;user-select:all;-webkit-user-select:all}
.name-line{display:none;margin:.6rem 0 1rem}
`

const page = (title, body) => `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><main>${body}</main></body></html>`

const tone = score => (score >= 85 ? 'ok' : score >= 60 ? 'mid' : 'bad')

export const login = (name, isNew, error) => page(`העבודות של ${name}`, `
<div class="login">
  <h1>שלום ${esc(name)} 👋</h1>
  <p>${isNew ? 'בוחרים קוד סודי שקל לזכור (לפחות 4 תווים). זה יהיה קוד הכניסה מעכשיו.' : 'מה הקוד הסודי?'}</p>
  <form method="post" action="/login">
    <input type="password" name="code" aria-label="קוד סודי" required minlength="4" maxlength="64" autofocus
      autocomplete="${isNew ? 'new-password' : 'current-password'}">
    ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
    <button>${isNew ? 'שמירה וכניסה' : 'כניסה'}</button>
  </form>
</div>`)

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
    <span class="title bidi">${esc(a.title)}</span><br>
    <span class="chip">${esc(a.subject)}</span>
    <span class="meta">${a.questions.length} שאלות · ${a.submitted_at ? `הוגש ${day(a.submitted_at)}` : `נוסף ${day(a.created_at)}`}</span>
  </span>
  ${!a.submitted_at ? '<span class="go">להתחיל ←</span>'
    : a.results?.some(r => r.unreadable) ? '<span class="badge mid">צריך לצלם שוב</span>'
    : a.score === null ? '<span class="badge mid">בבדיקה</span>' : `<span class="badge ${tone(a.score)}">${a.score}</span>`}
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

const header = a => `
<div class="top noprint"><a href="/">→ לכל המשימות</a></div>
<span class="chip">${esc(a.subject)}</span>
<h1 class="bidi">${esc(a.title)}</h1>
<p class="name-line">שם: ____________________ &nbsp; תאריך: ____________</p>
${a.intro ? `<p class="bidi">${esc(a.intro)}</p>` : ''}
${a.source_url ? `<p><a class="btn read" href="${esc(a.source_url)}" target="_blank" rel="noopener">📖 לקריאת הטקסט</a></p>` : ''}
${a.passage ? `<div class="passage bidi">${esc(a.passage)}</div>` : ''}`

const qtext = (q, i, tag, attrs = '') => `<${tag}${attrs} class="qt"><span class="n">${i + 1}.</span><span class="bidi">${esc(q.q)}</span></${tag}>`

// One photo answer: the chosen file is shrunk and saved on the server at once.
const photoSlot = (a, i, { src, saved, busy, reload }) => `<div class="photo" data-url="/a/${a.id}/photo/${i}" data-busy="${busy}"${saved ? ' data-state="saved"' : ''}${reload ? ' data-reload' : ''}>
<input type="file" id="p${i}" accept="image/*" class="noprint">
<p class="status noprint" role="status">${saved ? 'התמונה נשמרה' : ''}</p>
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
    inp.disabled = state === 'sending' || (state === 'saved' && 'reload' in slot.dataset)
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
    if (q.type === 'text') {
      return `<div class="card q">${qtext(q, i, 'label', ` for="q${i}"`)}<textarea id="q${i}" name="q${i}" dir="auto" maxlength="5000"></textarea></div>`
    }
    if (q.type === 'photo') {
      return `<div class="card q">${qtext(q, i, 'label', ` for="p${i}"`)}<p class="hint">פותרים במחברת, מצלמים ומעלים את התמונה</p>
${photoSlot(a, i, { src: saved.includes(i), saved: saved.includes(i), busy: 'שולחים את התמונה…' })}</div>`
    }
    const kind = q.type === 'single' ? 'radio' : 'checkbox'
    return `<div class="card q"><fieldset>${qtext(q, i, 'legend')}
${q.type === 'multi' ? '<p class="hint">אפשר לסמן יותר מתשובה אחת</p>' : ''}
${q.options.map((o, j) => `<label class="opt"><input type="${kind}" name="q${i}" value="${j}"><span class="bidi">${esc(o)}</span></label>`).join('')}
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
try {
  for (const [k, v] of JSON.parse(localStorage.getItem(key) || '[]')) {
    for (const el of f.querySelectorAll('[name="' + k + '"]')) {
      if (el.type === 'radio' || el.type === 'checkbox') { if (el.value === v) el.checked = true } else el.value = v
    }
  }
} catch (e) {}
const save = () => localStorage.setItem(key, JSON.stringify([...new FormData(f)]))
f.addEventListener('input', save)
${PHOTO_SCRIPT}
f.addEventListener('submit', e => {
  if (photoSlots.some(unsent)) {
    e.preventDefault()
    return alert('יש תמונה שעוד לא נשמרה. כדאי לחכות רגע, או ללחוץ על "לנסות שוב".')
  }
  const left = total - names().size - photoSlots.filter(s => s.dataset.state === 'saved').length
  const msg = (left ? 'נשארו ' + left + ' שאלות בלי תשובה. ' : '') + 'להגיש? אחרי ההגשה אי אפשר לשנות.'
  if (!confirm(msg)) return e.preventDefault()
  const b = document.getElementById('send'); b.disabled = true; b.textContent = 'בודקים את התשובות…'
})
</script>`)
}

const verdict = s => s === null ? ['mid', '⏳ ממתין לבדיקה'] : s === 1 ? ['ok', '✓ נכון'] : s === 0 ? ['bad', '✗ לא נכון'] : ['mid', '◐ נכון חלקית']

export function result(a) {
  const question = (q, i) => {
    const r = a.results[i], ans = a.answers[i]
    const [cls, label] = r.unreadable ? ['mid', '📷 צריך לצלם שוב'] : verdict(r.score)
    // A parent's correction replaces what explained the old score: the grader's feedback and the answer key.
    const fix = r.correction
    let body
    if (r.unreadable) {
      body = `${r.feedback ? `<p class="bidi">${esc(r.feedback)}</p>` : ''}
${photoSlot(a, i, { src: true, busy: 'בודקים את התמונה…', reload: true })}`
    } else if (q.type === 'text' || q.type === 'photo') {
      body = `${q.type === 'photo' && ans ? `<img class="shot" alt="" src="/a/${a.id}/photo/${i}" onerror="this.hidden=true">` : `<div class="mine bidi">${ans ? esc(ans) : '<span class="meta">לא נכתבה תשובה</span>'}</div>`}
${r.feedback && !fix ? `<p class="bidi">${esc(r.feedback)}</p>` : ''}
${r.score !== null && r.score < 1 ? `<p class="meta">תשובה לדוגמה:</p><p class="bidi">${esc(q.answer)}</p>` : ''}`
    } else {
      const picked = new Set(q.type === 'single' ? [ans] : ans)
      const right = new Set(fix ? [] : q.type === 'single' ? [q.correct] : q.correct)
      body = q.options.map((o, j) => {
        const state = right.has(j) ? 'right' : picked.has(j) && !fix ? 'wrong' : ''
        const note = [picked.has(j) && 'הבחירה שלך', right.has(j) && 'התשובה הנכונה'].filter(Boolean).join(' · ')
        return `<div class="opt ${state}"><span class="bidi">${esc(o)}</span>${note ? `<span class="meta" style="flex:none">${note}</span>` : ''}</div>`
      }).join('')
    }
    const corrected = fix ? `<p class="meta">✏️ הורה תיקן את הציון</p>${fix.note ? `<p class="bidi">${esc(fix.note)}</p>` : ''}` : ''
    return `<div class="card q">${qtext(q, i, 'div')}<div class="verdict ${cls}">${label}</div>${corrected}${body}</div>`
  }
  const waiting = a.results.filter(gradable).length
  const unreadable = a.results.filter(r => r.unreadable).length
  const retakeOnly = unreadable && !waiting
  return page(a.title, `${header(a)}
<div class="score">
  ${a.score === null ? `<span class="num mid">${retakeOnly ? '📷' : '⏳'}</span>` : `<span class="num ${tone(a.score)}">${a.score}</span>`}
  <div><strong>${a.score !== null ? 'הציון שלך' : retakeOnly ? 'צריך לצלם שוב' : 'התשובות בבדיקה'}</strong><br>
  <span class="meta">הוגש ${day(a.submitted_at)}${waiting && a.score !== null ? ` · ${waiting} שאלות עוד בבדיקה, הציון יתעדכן` : ''}${unreadable ? ' · הציון לא סופי · צריך לצלם שוב' : ''}</span></div>
</div>
${a.questions.map(question).join('')}
<div class="actions noprint"><button type="button" class="ghost" onclick="print()">🖨 הדפסה</button></div>
<script>localStorage.removeItem('draft:${a.id}')${unreadable ? PHOTO_SCRIPT : ''}</script>`)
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
    const lines = [`${mark} שאלה ${i + 1} · ${got}`, q.q.slice(0, 150)]
    lines.push(`✍️ התשובה שניתנה: ${String(q.options ? pick(q, a.answers[i]) : a.answers[i] || '—').slice(0, 300)}`)
    if (s !== 1) lines.push(`🎯 התשובה הנכונה: ${String(q.options ? pick(q, q.correct) : q.answer).slice(0, 300)}`)
    if (feedback) lines.push(`💬 ${feedback}`)
    return lines.join('\n')
  })
  const open = [unreadable && `צריך לצלם שוב: ${unreadable}`, pending && `${pending} שאלות עוד לא נבדקו`].filter(Boolean).join(', ')
  const head = [
    `📝 ${name} · הוגש: ${a.title} (${a.subject})`,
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
