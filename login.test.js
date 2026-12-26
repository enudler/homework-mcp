import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scryptSync, createHmac } from 'node:crypto'

const dir = mkdtempSync(join(tmpdir(), 'homework-login-'))
const DB_PATH = join(dir, 'test.db')
// A different kid per test, so that no count carries over.
const KIDS = ['old', 'schedule', 'day', 'quiet', 'restart', 'reset', 'known', 'upgrade', 'forged', 'other', 'success', 'elsewhere', 'once', 'both', 'down', 'told', 'length']
const SECRET = 's'.repeat(32)
Object.assign(process.env, { SECRET, MCP_TOKEN: 't'.repeat(32), KIDS: KIDS.map(k => `${k}:${k}`).join(','), BASE_DOMAIN: 'example.com', DB_PATH })
for (const k of ['OPENROUTER_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'CALENDAR_URL']) delete process.env[k]

// The database as the previous version left it, made before the first import.
const salt = 'a'.repeat(32)
const before = new DatabaseSync(DB_PATH)
before.exec(`
CREATE TABLE codes (kid TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE school_logins (kid TEXT PRIMARY KEY, username TEXT NOT NULL, password TEXT NOT NULL);
CREATE TABLE assignments (
  id TEXT PRIMARY KEY, kid TEXT NOT NULL, title TEXT NOT NULL, subject TEXT NOT NULL,
  intro TEXT, passage TEXT, source_url TEXT, questions TEXT NOT NULL, created_at INTEGER NOT NULL,
  submitted_at INTEGER, answers TEXT, results TEXT, score INTEGER, notified INTEGER NOT NULL DEFAULT 0
);
`)
const oldHash = `${salt}:${scryptSync('1234', salt, 32).toString('hex')}`
before.prepare('INSERT INTO codes (kid, hash) VALUES (?, ?)').run('old', oldHash)
before.prepare('INSERT INTO assignments (id, kid, title, subject, questions, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  .run('made-up1', 'old', 'made-up homework', 's', JSON.stringify([{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }]), Date.now())
before.close()

const { handler } = await import('./server.js')
const { waitMessage } = await import('./views.js')

const servers = []
const listen = h => {
  const server = http.createServer(h).listen(0)
  servers.push(server)
  return server
}
const main = listen(handler)
test.after(() => {
  for (const s of servers) s.close()
  rmSync(dir, { recursive: true, force: true })
})

// fetch cannot set Host, and the app reads the kid from it.
const call = (kid, path, { method = 'GET', cookie, body, server = main } = {}) => new Promise((resolve, reject) => {
  const headers = { host: `${kid}.example.com`, ...(cookie !== undefined && { cookie }), ...(body !== undefined && { 'content-type': 'application/x-www-form-urlencoded' }) }
  const req = http.request({ port: server.address().port, path, method, headers }, async res => {
    const text = Buffer.concat(await res.toArray()).toString()
    resolve({ status: res.statusCode, text, set: res.headers['set-cookie'] ?? [] })
  })
  req.on('error', reject).end(body)
})
const login = (kid, code, opts) => call(kid, '/login', { method: 'POST', body: String(new URLSearchParams({ code })), ...opts })
const status = async (...args) => (await login(...args)).status
const tool = async (name, args) => {
  const res = await fetch(`http://localhost:${main.address().port}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${'t'.repeat(32)}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return JSON.parse((await res.json()).result.content[0].text)
}

// The cookies a browser would send back: the session and the device mark.
const signIn = async (kid, code = 'right-code', opts) => {
  const res = await login(kid, code, opts)
  assert.equal(res.status, 303)
  const [s, d] = res.set.map(c => c.split(';')[0])
  return { s, d }
}
const count = (kid, device) => {
  const db = new DatabaseSync(DB_PATH)
  const row = db.prepare('SELECT n FROM login_fails WHERE kid = ? AND device = ?').get(kid, device)
  db.close()
  return row?.n ?? 0
}
const idOf = d => d.slice(2).split('.')[0]

// Stands in for Telegram and keeps what would have been sent.
const telegram = (t, reply = async () => ({ ok: true })) => {
  const sent = [], real = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (!url.startsWith('https://api.telegram.org/')) return real(url, options)
    sent.push(JSON.parse(options.body).text)
    return reply()
  })
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1' })
  t.after(() => { delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID })
  return sent
}

const MIN = 60_000, HOUR = 60 * MIN
const clock = t => {
  const time = { now: Date.now() }
  t.mock.method(Date, 'now', () => time.now)
  return time
}
const fail = async (kid, times, opts) => {
  for (let i = 0; i < times; i++) assert.equal(await status(kid, 'wrong-code', opts), 401)
}
// Five wrong codes, then checks the wait to the millisecond and leaves the clock at its end.
const lockFor = async (time, kid, minutes, opts) => {
  await fail(kid, 5, opts)
  time.now += minutes * MIN - 1
  assert.equal(await status(kid, 'wrong-code', opts), 429, `${minutes} minutes`)
  time.now += 1
}

test('data from before the change keeps working: a short code, the old cookie and the homework', async () => {
  const session = createHmac('sha256', SECRET).update(`old:${oldHash}`).digest('base64url')
  const page = await call('old', '/', { cookie: `s=${session}` })
  assert.ok(page.text.includes('made-up homework'))
  const res = await login('old', '1234')
  assert.equal(res.status, 303)
  assert.equal(res.set[0].split(';')[0], `s=${session}`)
})

test('the wait doubles after every five wrong codes, up to four hours', async t => {
  const time = clock(t)
  assert.equal(await status('schedule', 'right-code'), 303)
  for (const minutes of [5, 10, 20, 40, 80, 160, 240, 240]) await lockFor(time, 'schedule', minutes)
  assert.equal(await status('schedule', 'right-code'), 303)
})

test('a day of non-stop guessing gets fewer than 100 codes checked', async t => {
  const time = clock(t)
  const sent = telegram(t)
  await login('day', 'right-code')
  const seen = { 401: 0, 429: 0 }
  for (let i = 0; i < 24 * 120; i++) {
    seen[await status('day', 'wrong-code')]++
    time.now += 30_000
  }
  assert.deepEqual(seen, { 401: 55, 429: 24 * 120 - 55 })
  assert.equal(sent.length, 1)
})

test('a day without a checked wrong code starts over, and refused requests do not delay it', async t => {
  const time = clock(t)
  await login('quiet', 'right-code')
  await lockFor(time, 'quiet', 5)
  await lockFor(time, 'quiet', 10)
  await fail('quiet', 5)
  const last = time.now
  assert.equal(await status('quiet', 'wrong-code'), 429)
  // 23 hours later the count is still there: the next lock is the fourth, 40 minutes.
  time.now = last + 23 * HOUR
  await lockFor(time, 'quiet', 40)
  await fail('quiet', 5)
  const again = time.now
  time.now = again + 80 * MIN - 1
  assert.equal(await status('quiet', 'wrong-code'), 429)
  time.now = again + 24 * HOUR
  await lockFor(time, 'quiet', 5)
})

test('a restart keeps the wait', async t => {
  const time = clock(t)
  const sent = telegram(t)
  await login('restart', 'right-code')
  await fail('restart', 5)
  const restarted = listen((await import('./server.js?restart')).handler)
  time.now += 5 * MIN - 1
  assert.equal(await status('restart', 'right-code', { server: restarted }), 429)
  time.now += 1
  assert.equal(await status('restart', 'right-code', { server: restarted }), 303)
  assert.equal(sent.length, 1)
})

test('reset_code lets a new code be set at once', async t => {
  clock(t)
  await login('reset', 'right-code')
  await fail('reset', 5)
  assert.equal(await status('reset', 'right-code'), 429)
  await tool('reset_code', { kid: 'reset' })
  assert.equal(await status('reset', 'other-code'), 303)
})

test('a device that signed in before is not locked out by strangers, and does not lock them', async t => {
  clock(t)
  const { s, d } = await signIn('known')
  assert.match(s, /^s=./)
  assert.match(d, /^d=[\w-]{16}\.[\w-]{43}$/)
  await call('known', '/logout', { method: 'POST', cookie: `${s}; ${d}` })
  await fail('known', 5)
  assert.equal(await status('known', 'right-code'), 429)
  // Signing in again keeps the same mark.
  assert.equal((await signIn('known', 'right-code', { cookie: d })).d, d)
  const other = (await signIn('elsewhere')).d
  assert.equal(await status('known', 'right-code', { cookie: other }), 429)

  await fail('known', 5, { cookie: d })
  assert.equal(await status('known', 'right-code', { cookie: d }), 429)
  assert.equal(count('known', ''), 5)
})

test('a marked device that locks itself leaves strangers alone', async t => {
  clock(t)
  const { d } = await signIn('other')
  await fail('other', 5, { cookie: d })
  assert.equal(await status('other', 'right-code', { cookie: d }), 429)
  assert.equal(await status('other', 'right-code'), 303)
})

test('the home page and logout give a signed-in device its mark', async () => {
  const { s, d } = await signIn('upgrade')
  const home = cookie => call('upgrade', '/', { cookie })
  const [mark, ...rest] = (await home(s)).set
  assert.match(mark, /^d=[\w-]+\.[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000$/)
  assert.deepEqual(rest, [])
  assert.deepEqual((await home(`${s}; ${d}`)).set, [])
  assert.equal((await home(`${s}; d=made.up`)).set.length, 1)
  const out = (await call('upgrade', '/logout', { method: 'POST', cookie: s })).set
  assert.match(out[0], /^s=; .*Max-Age=0$/)
  assert.match(out[1], /^d=[\w-]+\./)
  assert.equal((await call('upgrade', '/logout', { method: 'POST', cookie: `${s}; ${d}` })).set[1].split(';')[0], d)
  // Without a session there is nothing to mark.
  assert.deepEqual((await home('')).set, [])
})

test('an edited, foreign or outdated mark counts as a stranger, and a mark alone opens nothing', async t => {
  clock(t)
  const { s, d } = await signIn('forged')
  const foreign = (await signIn('upgrade')).d
  assert.ok((await call('forged', '/', { cookie: d })).text.includes('name="code"'))
  await fail('forged', 5)
  const [id, mac] = d.slice(2).split('.')
  const flip = v => (v[0] === 'A' ? 'B' : 'A') + v.slice(1)
  for (const bad of [`d=${flip(id)}.${mac}`, `d=${id}.${flip(mac)}`, 'd=', `d=${id}`, `d=${id}.`, foreign, `d=${mac}`]) {
    assert.equal(await status('forged', 'right-code', { cookie: bad }), 429, bad)
  }
  assert.equal(await status('forged', 'right-code', { cookie: d }), 303)
  // After a reset and a new code, the old mark is a stranger's.
  await tool('reset_code', { kid: 'forged' })
  await signIn('forged', 'newer-code')
  await fail('forged', 5)
  assert.equal(await status('forged', 'newer-code', { cookie: `${s}; ${d}` }), 429)
})

test("success clears a marked device's count, not the strangers'", async t => {
  clock(t)
  const { d } = await signIn('success')
  await fail('success', 3)
  await fail('success', 4, { cookie: d })
  assert.equal(count('success', idOf(d)), 4)
  await signIn('success', 'right-code', { cookie: d })
  assert.equal(count('success', idOf(d)), 0)
  assert.equal(count('success', ''), 3)
  await signIn('success')
  assert.equal(count('success', ''), 3)
})

test('the parent hears once per incident, and again after a quiet day', async t => {
  const time = clock(t)
  const sent = telegram(t)
  await signIn('once', 'right-code')
  await fail('once', 4)
  assert.equal(sent.length, 0)
  await fail('once', 1)
  assert.deepEqual(sent, ['🔒 כמה קודים שגויים בכניסה של once (ממכשיר לא מוכר).\nהכניסה משם מושהית, וההמתנה תגדל אם הניסיונות יימשכו.'])
  time.now += 5 * MIN
  await lockFor(time, 'once', 10)
  assert.equal(sent.length, 1)
  time.now += 24 * HOUR
  await fail('once', 5)
  assert.equal(sent.length, 2)
})

test('strangers and a known device are separate incidents, and no alert carries a code or a cookie', async t => {
  clock(t)
  const sent = telegram(t)
  const { s, d } = await signIn('both', 'real-code-123')
  for (let i = 0; i < 5; i++) assert.equal(await status('both', `guess-${i}-zz`), 401)
  for (let i = 0; i < 5; i++) assert.equal(await status('both', `typo-${i}-zz`, { cookie: d }), 401)
  assert.equal(sent.length, 2)
  assert.match(sent[1], /ממכשיר שכבר נכנס בעבר/)
  const all = sent.join()
  for (const secret of ['real-code-123', 'guess-', 'typo-', s.slice(2), d.slice(2), idOf(d)]) assert.ok(!all.includes(secret), secret)
})

test('a failing Telegram does not change the login answer, and without settings nothing is sent', async t => {
  const time = clock(t)
  t.mock.method(console, 'error', () => {})
  let reply = async () => { throw new TypeError('offline') }
  const sent = telegram(t, () => reply())
  await signIn('down')
  await fail('down', 5)
  time.now += 24 * HOUR
  reply = async () => ({ ok: false, status: 500 })
  await fail('down', 5)
  assert.equal(sent.length, 2)
  time.now += 24 * HOUR
  delete process.env.TELEGRAM_CHAT_ID
  await fail('down', 5)
  assert.equal(sent.length, 2)
})

test('the wait is told in Hebrew hours and minutes', () => {
  const text = time => `עשינו כמה ניסיונות, ועכשיו זמן להפסקה קטנה 🙂 אפשר לנסות שוב בעוד ${time}. אם הקוד נשכח, אפשר לבקש עזרה מההורים.`
  for (const [ms, time] of [
    [1, 'דקה'], [2 * MIN, 'שתי דקות'], [40 * MIN, '40 דקות'], [HOUR, 'שעה'], [61 * MIN, 'שעה ודקה'], [62 * MIN, 'שעה ושתי דקות'],
    [160 * MIN, 'שעתיים ו-40 דקות'], [240 * MIN, '4 שעות'],
  ]) assert.equal(waitMessage(ms), text(time))
})

test('the page that starts a lock, and every locked page, says how long to wait', async t => {
  const time = clock(t)
  await signIn('told')
  for (let i = 0; i < 4; i++) assert.ok((await login('told', 'wrong-code')).text.includes('הקוד לא נכון'))
  const fifth = await login('told', 'wrong-code')
  assert.equal(fifth.status, 401)
  assert.ok(fifth.text.includes(waitMessage(5 * MIN)))
  time.now += 3 * MIN
  const locked = await login('told', 'right-code')
  assert.equal(locked.status, 429)
  assert.ok(locked.text.includes(waitMessage(2 * MIN)))
})

test('a new code needs 6 to 64 characters; an existing account counts any wrong code', async () => {
  const page = await call('length', '/')
  assert.ok(page.text.includes('לפחות 6 תווים') && page.text.includes('minlength="6"'))
  for (const code of ['12345', 'x'.repeat(65)]) {
    const res = await login('length', code)
    assert.equal(res.status, 400)
    assert.ok(res.text.includes('הקוד צריך להיות באורך 6 תווים לפחות'))
  }
  assert.ok((await call('length', '/')).text.includes('minlength="6"'))
  assert.equal(await status('length', '123456'), 303)
  assert.ok((await call('length', '/')).text.includes('minlength="4"'))
  assert.equal(await status('length', '123'), 401)
  assert.equal(count('length', ''), 1)
})
