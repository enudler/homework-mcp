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
const KIDS = ['old', 'schedule', 'day', 'quiet', 'restart', 'reset']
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
  await login('day', 'right-code')
  const seen = { 401: 0, 429: 0 }
  for (let i = 0; i < 24 * 120; i++) {
    seen[await status('day', 'wrong-code')]++
    time.now += 30_000
  }
  assert.deepEqual(seen, { 401: 55, 429: 24 * 120 - 55 })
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
  await login('restart', 'right-code')
  await fail('restart', 5)
  const restarted = listen((await import('./server.js?restart')).handler)
  time.now += 5 * MIN - 1
  assert.equal(await status('restart', 'right-code', { server: restarted }), 429)
  time.now += 1
  assert.equal(await status('restart', 'right-code', { server: restarted }), 303)
})

test('reset_code lets a new code be set at once', async t => {
  clock(t)
  await login('reset', 'right-code')
  await fail('reset', 5)
  assert.equal(await status('reset', 'right-code'), 429)
  await tool('reset_code', { kid: 'reset' })
  assert.equal(await status('reset', 'other-code'), 303)
})
