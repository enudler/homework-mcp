import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dir = mkdtempSync(join(tmpdir(), 'homework-retry-'))
const DB_PATH = join(dir, 'homework.db')
Object.assign(process.env, {
  SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: 'dana:Dana', BASE_DOMAIN: 'example.com', DB_PATH,
  OPENROUTER_API_KEY: 'fake-key', TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1',
})

// A database as the version before these tables left it: finished homework in every notified state.
const old = new DatabaseSync(DB_PATH)
old.exec(`CREATE TABLE assignments (
  id TEXT PRIMARY KEY, kid TEXT NOT NULL, title TEXT NOT NULL, subject TEXT NOT NULL,
  intro TEXT, passage TEXT, source_url TEXT, questions TEXT NOT NULL, created_at INTEGER NOT NULL,
  submitted_at INTEGER, answers TEXT, results TEXT, score INTEGER, notified INTEGER NOT NULL DEFAULT 0
)`)
for (const notified of [0, 1, 2]) {
  old.prepare('INSERT INTO assignments VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, 1, 2, ?, ?, 100, ?)')
    .run(`old${notified}`, 'dana', 't', 's', '[{"type":"text","q":"q","answer":"a","points":1}]', '["x"]', '[{"score":1}]', notified)
}
const oldRows = old.prepare('SELECT * FROM assignments ORDER BY id').all()

// Grader and Telegram, both stubbed. `grader` and `telegram` say how the next requests go.
let requests = [], sent = [], grader, telegram
const realFetch = globalThis.fetch
globalThis.fetch = async (url, { body }) => {
  if (url.startsWith('https://api.telegram.org/')) {
    const text = JSON.parse(body).text
    sent.push(text)
    return (await telegram(text)) ?? { ok: true }
  }
  const { items } = JSON.parse(JSON.parse(body).messages[1].content[0].text)
  requests.push(items.map(x => x.i))
  return (await grader(items)) ?? reply(items.map(({ i }) => ({ i, score: 1, feedback: 'ok' })))
}
const reply = grades => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(grades) } }] }) })

const { handler, sweep } = await import('./server.js')
const server = http.createServer(handler).listen(0)
test.after(() => {
  server.close()
  globalThis.fetch = realFetch
  rmSync(dir, { recursive: true, force: true })
})

const call = (path, { host = 'dana.example.com', method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ port: server.address().port, path, method, headers: { ...headers, host } }, async res => {
    resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(await res.toArray()).toString() })
  })
  req.on('error', reject).end(body)
})
const tool = async (name, args) => JSON.parse(JSON.parse((await call('/mcp', {
  host: 'homework:3000', method: 'POST', headers: { authorization: `Bearer ${'t'.repeat(32)}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
})).text).result.content[0].text)
const form = data => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams(data)) })
const cookie = (await call('/login', form({ code: 'secret-code' }))).headers['set-cookie'][0].split(';')[0]

const text = { type: 'text', q: 'q', answer: 'a' }
const create = async (questions = [text]) => (await tool('create_assignment', { kid: 'dana', title: 't', subject: 's', questions })).id
const submit = (id, answers = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`q${i}`, 'x']))) => {
  const f = form(answers)
  return call(`/a/${id}`, { ...f, headers: { ...f.headers, cookie } })
}
const open = id => call(`/a/${id}`, { headers: { cookie } })
const upload = (id, i = 0) => call(`/a/${id}/photo/${i}`, { method: 'POST', headers: { cookie, 'content-type': 'image/jpeg' }, body: Buffer.from([0xff, 0xd8, 0xff, 1]) })
const get = id => tool('get_assignment', { id })
const rows = (sql, ...args) => old.prepare(sql).all(...args)
const notified = id => rows('SELECT notified FROM assignments WHERE id = ?', id)[0].notified
const queued = () => rows('SELECT * FROM reports')
const settle = () => new Promise(r => setTimeout(r, 20))
const until = async done => {
  for (let n = 0; n < 100 && !done(); n++) await settle()
  assert.ok(done())
}

const down = () => ({ ok: false, status: 500, text: async () => 'made-up error' })
const offline = code => () => { throw new TypeError('fetch failed', { cause: { code } }) }
const timeout = () => { throw new DOMException('timed out', 'TimeoutError') }
const hold = () => {
  const release = []
  return { release, answer: () => new Promise(resolve => release.push(resolve)) }
}

const MIN = 60_000, HOUR = 60 * MIN
let clock = Date.now()
test.beforeEach(t => {
  old.exec("DELETE FROM assignments WHERE id NOT LIKE 'old%'; DELETE FROM grading_retries; DELETE FROM reports")
  requests = []
  sent = []
  grader = () => {}
  telegram = () => {}
  clock += 100 * HOUR
  t.mock.timers.enable({ apis: ['Date'], now: clock })
  t.mock.method(console, 'error', () => {})
})
const reports = () => sent.filter(m => m.startsWith('📝'))
// Moves the clock and runs one sweep, as the timer would.
const after = async (t, ms) => {
  t.mock.timers.tick(ms)
  await sweep()
  await settle()
}

test('an existing database starts unchanged and sends no old reports', async t => {
  await after(t, MIN)
  assert.deepEqual([requests, sent], [[], []])
  assert.deepEqual(rows('SELECT * FROM assignments ORDER BY id'), oldRows)
  assert.deepEqual(queued(), [])
})

test('after an outage sweep() grades with no page open, and one final report follows', async t => {
  grader = down
  telegram = down
  const id = await create()
  await submit(id)
  telegram = () => {}
  await settle()
  sent = []
  grader = () => {}
  await after(t, 3 * MIN)
  assert.deepEqual((await get(id)).scores, [1])
  assert.equal(reports().length, 1)
  assert.match(reports()[0], /ציון: 100\n/)
  assert.equal(notified(id), 2)
  assert.deepEqual(queued(), [])
  assert.deepEqual(rows('SELECT * FROM grading_retries'), [])
})

test('the gaps grow, 6 automatic rounds a day is the limit across pages, sweeps and restarts', async t => {
  grader = down
  const id = await create()
  await submit(id)
  requests = []
  const restarted = await import('./server.js?restart')
  let count = 0
  for (const [n, gap] of [2, 10, 30, 90, 240, 480].entries()) {
    t.mock.timers.tick(gap * MIN)
    await open(id)
    await sweep()
    assert.equal(requests.length, count, `no round before gap ${gap}`)
    t.mock.timers.tick(1000)
    if (n % 3 === 0) await open(id)
    else await (n % 3 === 1 ? sweep : restarted.sweep)()
    await open(id)
    await sweep()
    assert.equal(requests.length, ++count, `one round after gap ${gap}`)
  }
  await after(t, 9 * HOUR)
  await open(id)
  await restarted.sweep()
  assert.equal(requests.length, 6)
  await after(t, HOUR)
  assert.equal(requests.length, 7)
})

test('a retake after the limit is used up is still graded', async t => {
  grader = items => reply([{ i: items[0].i, unreadable: true }])
  const id = await create([{ ...text, type: 'photo' }])
  await upload(id)
  await submit(id, {})
  old.prepare('INSERT OR REPLACE INTO grading_retries VALUES (?, ?, 6, ?)').run(id, Date.now(), Date.now())
  requests = []
  await after(t, HOUR)
  assert.equal(requests.length, 0, 'an unreadable photo is not sent again')
  grader = () => {}
  assert.equal((await upload(id)).status, 204)
  assert.deepEqual((await get(id)).scores, [1])
})

test('corrected, unsubmitted and finished homework make no requests', async t => {
  grader = down
  const corrected = await create()
  await submit(corrected)
  await tool('correct_grade', { id: corrected, question: 1, score: 1 })
  grader = () => {}
  await create()
  await submit(await create())
  requests = []
  await after(t, HOUR)
  assert.equal(requests.length, 0)
})

for (const [name, fail] of Object.entries({
  'HTTP 402': () => ({ ok: false, status: 402, text: async () => 'made-up error' }),
  'a timeout': timeout,
  'bad JSON': () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }),
})) {
  test(`only the group that failed with ${name} is sent again by sweep()`, async t => {
    grader = items => (items[0].i === 8 ? fail() : undefined)
    const id = await create(Array(9).fill(text))
    await submit(id)
    grader = () => {}
    requests = []
    await after(t, 3 * MIN)
    assert.deepEqual(requests, [[8]])
    assert.deepEqual((await get(id)).scores, Array(9).fill(1))
  })
}

test('submitted homework without results is graded, and one broken row does not stop the others', async t => {
  const broken = await create(), id = await create()
  old.prepare("UPDATE assignments SET submitted_at = 1, answers = '[\"x\"]' WHERE id IN (?, ?)").run(broken, id)
  old.prepare("UPDATE assignments SET questions = 'not json' WHERE id = ?").run(broken)
  await after(t, MIN)
  assert.deepEqual((await get(id)).scores, [1])
  assert.equal(requests.length, 1)
})

test('sweeps during a held round, or at the same time, send nothing twice and use no budget', async t => {
  const held = hold()
  grader = held.answer
  const id = await create()
  const done = submit(id)
  await until(() => requests.length === 1)
  await after(t, HOUR)
  assert.equal(requests.length, 1)
  assert.equal(rows('SELECT n FROM grading_retries')[0].n, 0)
  held.release[0](down())
  await done
  t.mock.timers.tick(3 * MIN)
  const first = sweep(), second = sweep()
  await until(() => requests.length === 2)
  await second
  held.release[1](down())
  await first
  assert.equal(requests.length, 2)
  assert.equal(rows('SELECT n FROM grading_retries')[0].n, 1)
})

test('homework deleted during a sweep is harmless', async t => {
  grader = down
  const id = await create()
  await submit(id)
  const held = hold()
  grader = held.answer
  t.mock.timers.tick(3 * MIN)
  const done = sweep()
  await until(() => held.release.length === 1)
  await tool('delete_assignment', { id })
  held.release[0](down())
  await done
  assert.deepEqual([rows('SELECT * FROM grading_retries'), queued()], [[], []])
})

for (const [name, fail] of Object.entries({ 'HTTP 500': down, ENOTFOUND: offline('ENOTFOUND') })) {
  test(`a report that fails with ${name} is sent again after the gap, then marked`, async t => {
    telegram = fail
    const id = await create()
    await submit(id)
    await settle()
    assert.equal(notified(id), 0)
    telegram = () => {}
    await after(t, MIN - 1000)
    assert.equal(sent.length, 1)
    await after(t, 1000)
    assert.equal(sent.length, 2)
    assert.equal(notified(id), 2)
    assert.deepEqual(queued(), [])
  })
}

test('5 failed sends, then no more', async t => {
  telegram = down
  const id = await create()
  await submit(id)
  await settle()
  for (const gap of [1, 5, 30, 120, 600, 6000]) await after(t, gap * MIN)
  assert.equal(sent.length, 5)
  assert.equal(notified(id), 0)
})

test('a send that timed out is not repeated, also after a restart', async t => {
  telegram = timeout
  const id = await create()
  await submit(id)
  await settle()
  telegram = () => {}
  await after(t, HOUR)
  await (await import('./server.js?restart-timeout')).sweep()
  assert.equal(sent.length, 1)
  assert.equal(notified(id), 0)
})

test('a crash during a send: not sent again', async t => {
  const held = hold()
  telegram = held.answer
  await submit(await create())
  await until(() => held.release.length === 1)
  t.mock.timers.tick(HOUR)
  await (await import('./server.js?restart-crash')).sweep()
  assert.equal(sent.length, 1)
  held.release[0]({ ok: true })
  await settle()
})

test('a retry starts at the message that failed', async t => {
  let n = 0
  telegram = () => (++n === 2 ? down() : undefined)
  const long = { type: 'text', q: 'q'.repeat(150), answer: 'a'.repeat(300) }
  const id = await create(Array(15).fill(long))
  grader = items => reply(items.map(({ i }) => ({ i, score: 0, feedback: 'f'.repeat(600) })))
  await submit(id, Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`q${i}`, 'x'.repeat(300)])))
  await settle()
  const parts = JSON.parse(queued()[0].parts)
  assert.ok(parts.length >= 3)
  assert.deepEqual(sent, parts.slice(0, 2))
  sent = []
  await after(t, MIN)
  assert.deepEqual(sent, parts.slice(1))
  assert.equal(notified(id), 2)
})

test('a final grade replaces a queued partial report', async t => {
  telegram = down
  grader = down
  const id = await create()
  await submit(id)
  await settle()
  sent = []
  telegram = () => {}
  grader = () => {}
  await after(t, 3 * MIN)
  assert.equal(reports().length, 1)
  assert.match(reports()[0], /ציון: 100\n/)
})

test('a final grade during a partial send is sent after it, once', async t => {
  const held = hold()
  telegram = m => (m.startsWith('📝') && !held.release.length ? held.answer() : undefined)
  grader = down
  const id = await create()
  await submit(id)
  await until(() => held.release.length === 1)
  grader = () => {}
  await after(t, 3 * MIN)
  assert.equal(reports().length, 1)
  held.release[0](down())
  await settle()
  assert.equal(reports().length, 2)
  assert.match(reports()[1], /ציון: 100\n/)
  await after(t, HOUR)
  assert.equal(reports().length, 2)
  assert.equal(notified(id), 2)
})

test('a retry has a correction made meanwhile', async t => {
  telegram = down
  grader = items => reply(items.map(({ i }) => ({ i, score: 0 })))
  const id = await create()
  await submit(id)
  await settle()
  await tool('correct_grade', { id, question: 1, score: 1 })
  telegram = () => {}
  sent = []
  await after(t, MIN)
  assert.match(reports()[0], /ציון: 100\n/)
})

test('a deleted assignment drops its report, and without Telegram nothing is queued', async t => {
  telegram = down
  const id = await create()
  await submit(id)
  await settle()
  await tool('delete_assignment', { id })
  assert.deepEqual(queued(), [])
  const token = process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_BOT_TOKEN
  try {
    await submit(await create())
    await after(t, HOUR)
    assert.deepEqual(queued(), [])
  } finally {
    process.env.TELEGRAM_BOT_TOKEN = token
  }
})

const reopen = id => tool('reopen_assignment', { id })
const counts = () => rows('SELECT n FROM grading_retries').map(x => x.n)
const busy = async id => assert.match((await call('/mcp', {
  host: 'homework:3000', method: 'POST', headers: { authorization: `Bearer ${'t'.repeat(32)}` },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'reopen_assignment', arguments: { id } } }),
})).text, /being graded right now/)

test('a reopen clears the retry count and the queued report, and the resend starts both afresh', async t => {
  grader = down
  telegram = down
  const id = await create()
  await submit(id)
  await settle()
  await after(t, 3 * MIN)
  assert.deepEqual([counts(), queued().length], [[1], 1])
  await reopen(id)
  assert.deepEqual([counts(), queued()], [[], []])
  requests = []
  sent = []
  telegram = () => {}
  await after(t, HOUR)
  assert.deepEqual([requests, sent], [[], []], 'nothing happens while it is open')
  await submit(id)
  assert.deepEqual(counts(), [0])
  grader = () => {}
  await after(t, 3 * MIN)
  assert.equal(reports().length, 2, 'the partial report of the resend, then its final one')
  await reopen(id)
  sent = []
  t.mock.timers.tick(MIN)
  await submit(id)
  await settle()
  await after(t, HOUR)
  assert.equal(reports().length, 1)
  assert.equal(notified(id), 2)
})

test('a reopen is refused while a retry is under way, also between and after failed requests', async t => {
  grader = down
  const id = await create(Array(9).fill(text))
  await submit(id)
  const held = hold()
  grader = held.answer
  requests = []
  t.mock.timers.tick(3 * MIN)
  const done = sweep()
  await until(() => held.release.length === 1)
  await busy(id)
  held.release[0](down())
  await until(() => held.release.length === 2)
  await busy(id)
  // The failed answers are not retried beside the round that is still running.
  t.mock.timers.tick(HOUR)
  await open(id)
  assert.equal(requests.length, 2)
  held.release[1](down())
  await done
  assert.equal((await reopen(id)).reopened, true)
})

for (const [name, change] of Object.entries({ 'open again': 'NULL', 'sent again': 'submitted_at + 1' })) {
  test(`a retry writes no grade onto a homework that is ${name}, and sends no further request`, async t => {
    grader = down
    const id = await create(Array(9).fill(text))
    await submit(id)
    await settle()
    const held = hold()
    grader = held.answer
    requests = []
    sent = []
    t.mock.timers.tick(3 * MIN)
    const done = sweep()
    await until(() => held.release.length === 1)
    // The tool refuses this during a round, so the row is changed directly.
    old.prepare(`UPDATE assignments SET submitted_at = ${change} WHERE id = ?`).run(id)
    held.release[0](reply([{ i: 0, score: 1 }]))
    await done
    assert.deepEqual(rows('SELECT results FROM assignments WHERE id = ?', id).map(x => JSON.parse(x.results)[0].score), [null])
    assert.equal(requests.length, 1)
    assert.deepEqual(sent, [])
  })
}

for (const [name, outcome] of Object.entries({ arrives: () => ({ ok: true }), fails: down })) {
  test(`a report that ${name} after a reopen and resend leaves the new report alone`, async t => {
    const held = hold()
    telegram = m => (m.startsWith('📝') && !held.release.length ? held.answer() : undefined)
    const id = await create()
    await submit(id, { q0: 'first' })
    await until(() => held.release.length === 1)
    await reopen(id)
    t.mock.timers.tick(MIN)
    await submit(id, { q0: 'second' })
    held.release[0](outcome())
    await settle()
    assert.equal(reports().length, 2)
    assert.match(reports()[1], /second/)
    assert.equal(notified(id), 2)
    assert.deepEqual(queued(), [])
  })
}

test('a report that arrives after a reopen does not mark the open homework as reported', async t => {
  const held = hold()
  telegram = held.answer
  const id = await create()
  await submit(id)
  await until(() => held.release.length === 1)
  await reopen(id)
  held.release[0]({ ok: true })
  await settle()
  assert.equal(notified(id), 0)
  assert.deepEqual(queued(), [])
})

const refused = errors => Object.assign(new AggregateError(errors), { code: 'ETIMEDOUT' })
for (const [name, cause, again] of [
  ['while connecting', { code: 'ETIMEDOUT', syscall: 'connect' }, true],
  ['while connecting to every address', refused([{ code: 'ETIMEDOUT', syscall: 'connect' }, { code: 'ECONNREFUSED', syscall: 'connect' }]), true],
  ['while reading', { code: 'ETIMEDOUT', syscall: 'read' }, false],
]) {
  test(`a send that timed out ${name} is ${again ? '' : 'not '}repeated`, async t => {
    telegram = () => { throw new TypeError('fetch failed', { cause }) }
    await submit(await create())
    await settle()
    telegram = () => {}
    await after(t, MIN)
    assert.equal(sent.length, again ? 2 : 1)
  })
}
