import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

const fake = {
  SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: 'dana:Dana', BASE_DOMAIN: 'example.com', DB_PATH: ':memory:',
  OPENROUTER_API_KEY: 'fake-key', TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1',
}
const realEnv = { ...process.env }
const realFetch = globalThis.fetch
Object.assign(process.env, fake)
const { handler } = await import('./server.js')
const { telegramText } = await import('./views.js')

// The measured size of one graded answer, in completion tokens (rounded).
const TOKENS_PER_ANSWER = 235
let requests = [], sent = [], behave = () => {}
const indexes = r => r.items.map(x => x.i)

// Replies with one grade per item; over max_tokens the JSON is cut off, as a real model's would be.
function graded(body, items, finish) {
  const full = JSON.stringify(items.map(({ i }) => ({ i, score: 1, feedback: 'ok' })))
  const cut = finish === 'length' || items.length * TOKENS_PER_ANSWER > body.max_tokens
  return {
    ok: true,
    json: async () => ({
      model: 'fake', usage: { prompt_tokens: 10, completion_tokens: 20, cost: 0.001 },
      choices: [{ finish_reason: cut ? 'length' : 'stop', message: { content: cut ? full.slice(0, full.length / 2) : full } }],
    }),
  }
}

globalThis.fetch = async (url, options) => {
  if (url === 'https://api.telegram.org/botfake-token/sendMessage') {
    sent.push(JSON.parse(options.body).text)
    return { ok: true }
  }
  if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw new Error(`unexpected request to ${url}`)
  const body = JSON.parse(options.body)
  const [first, ...rest] = body.messages[1].content
  const { items, passage } = JSON.parse(first.text)
  const request = { body, items, passage, images: rest.filter(p => p.type === 'image_url').map(p => p.image_url.url) }
  requests.push(request)
  return (await behave(request)) ?? graded(body, items)
}

const server = http.createServer(handler).listen(0)
test.after(() => {
  server.close()
  globalThis.fetch = realFetch
  for (const k of Object.keys(fake)) {
    if (k in realEnv) process.env[k] = realEnv[k]
    else delete process.env[k]
  }
})

const call = (path, { host = 'dana.example.com', method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ port: server.address().port, path, method, headers: { ...headers, host } }, async res => {
    resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(await res.toArray()).toString() })
  })
  req.on('error', reject).end(body)
})
const tool = async (name, args) => {
  const res = await call('/mcp', {
    host: 'homework:3000', method: 'POST', headers: { authorization: `Bearer ${fake.MCP_TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return JSON.parse(JSON.parse(res.text).result.content[0].text)
}
const form = data => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams(data)) })
const cookie = (await call('/login', form({ code: 'secret-code' }))).headers['set-cookie'][0].split(';')[0]
// Telegram sends are chained and not awaited by the app.
const settle = () => new Promise(r => setTimeout(r, 20))
const reports = () => sent.filter(t => t.startsWith('📝'))
const alerts = () => sent.filter(t => t.startsWith('⚠️'))
const calls = async () => (await tool('get_stats', {})).grading.grading_calls

const text = n => ({ type: 'text', q: `made-up question ${n}`, answer: 'made-up model answer' })
async function create(questions, extra) {
  const { id } = await tool('create_assignment', { kid: 'dana', title: 'made-up title', subject: 's', questions, ...extra })
  return id
}
const submit = (id, answers) => {
  const f = form(answers)
  return call(`/a/${id}`, { ...f, headers: { ...f.headers, cookie } })
}
const answered = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, `made-up answer ${i}`]))
const open = id => call(`/a/${id}`, { headers: { cookie } })
const scores = async id => (await tool('get_assignment', { id })).scores
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i)
const texts = n => range(0, n).map(text)

test.beforeEach(t => {
  requests = []
  sent = []
  behave = () => {}
  // An hour apart, so the one-alert-per-hour limit of one test does not reach the next.
  clock += 2 * 3600_000
  t.mock.timers.enable({ apis: ['Date'], now: clock })
})
let clock = Date.now()

test('25 written answers are graded in groups of 4, with one final report', async () => {
  const id = await create(texts(25), { passage: 'made-up passage' })
  const before = (await calls()) ?? 0
  await submit(id, answered(25))
  await settle()
  assert.deepEqual(requests.map(indexes), [...range(0, 6).map(n => range(4 * n, 4 * n + 4)), [24]])
  for (const r of requests) {
    assert.equal(r.body.max_tokens, 2000)
    assert.equal(r.passage, 'made-up passage')
  }
  assert.deepEqual(await scores(id), Array(25).fill(1))
  assert.equal(await calls() - before, 7)
  assert.equal(reports().length, 1)
  const a = await tool('get_assignment', { id })
  const parts = telegramText('Dana', {
    ...a, score: a.score, answers: a.untrusted_child_text.answers,
    results: a.scores.map((score, i) => ({ score, feedback: a.untrusted_child_text.feedback[i] })),
  }, a.url)
  assert.deepEqual(sent, parts)
})

test('4 written answers make one request, choice-only homework makes none', async () => {
  await submit(await create(texts(4)), answered(4))
  assert.equal(requests.length, 1)
  requests = []
  const id = await create([{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }])
  await submit(id, { q0: '0' })
  assert.equal(requests.length, 0)
  assert.equal((await tool('get_assignment', { id })).score, 100)
})

test('each group carries only its own pictures', async () => {
  const photos = [6, 7, 8]
  const url = i => `data:image/jpeg;base64,/9j/${'A'.repeat((i - 5) * 4)}`
  const id = await create(range(0, 10).map(i => (photos.includes(i) ? { ...text(i), type: 'photo' } : text(i))))
  await submit(id, { ...answered(10), ...Object.fromEntries(photos.map(i => [`q${i}`, url(i)])) })
  assert.deepEqual(requests.map(r => r.images), [[], [url(6), url(7)], [url(8)]])
})

const failures = {
  'HTTP 500': () => ({ ok: false, status: 500, text: async () => 'made-up error' }),
  'a timeout': () => { throw new DOMException('timed out', 'TimeoutError') },
  'unreadable content': () => ({ ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] }) }),
}
for (const [name, fail] of Object.entries(failures)) {
  test(`a group that fails with ${name} is the only one sent again, after 2 minutes`, async t => {
    t.mock.method(console, 'error', () => {})
    const id = await create(texts(20))
    behave = r => (r.items[0].i === 8 ? fail() : undefined)
    await submit(id, answered(20))
    await settle()
    assert.deepEqual(await scores(id), [...Array(8).fill(1), ...Array(4).fill(null), ...Array(8).fill(1)])
    assert.equal(alerts().length, 1)
    assert.equal(reports().length, 1)

    requests = []
    behave = () => {}
    t.mock.timers.tick(60_000)
    await open(id)
    assert.equal(requests.length, 0)

    sent = []
    t.mock.timers.tick(61_000)
    await open(id)
    await settle()
    assert.deepEqual(requests.map(indexes), [range(8, 12)])
    assert.deepEqual(await scores(id), Array(20).fill(1))
    assert.equal(reports().length, 1)
    assert.ok(!reports()[0].includes('⏳'))

    requests = []
    sent = []
    t.mock.timers.tick(121_000)
    await open(id)
    await settle()
    assert.equal(requests.length, 0)
    assert.equal(sent.length, 0)
  })
}

test('a cut-off reply is logged as such and counted, and the other groups are saved', async t => {
  const log = t.mock.method(console, 'error', () => {})
  const id = await create(texts(20))
  const before = await calls()
  behave = r => (r.items[0].i === 8 ? graded(r.body, r.items, 'length') : undefined)
  await submit(id, answered(20))
  assert.equal(log.mock.callCount(), 1)
  assert.match(log.mock.calls[0].arguments.join(' '), /finish_reason "length"/)
  assert.deepEqual(await scores(id), [...Array(8).fill(1), ...Array(4).fill(null), ...Array(8).fill(1)])
  assert.equal(await calls() - before, 5)
})

test('a group is saved when it arrives, and the report waits for the last one', async () => {
  const id = await create(texts(20))
  let release
  const held = new Promise(resolve => { release = resolve })
  behave = async r => { if (r.items[0].i === 8) await held }
  const done = submit(id, answered(20))
  try {
    for (let n = 0; n < 100 && requests.length < 5; n++) await settle()
    assert.equal(requests.length, 5)
    await settle()
    assert.deepEqual(await scores(id), [...Array(8).fill(1), ...Array(4).fill(null), ...Array(8).fill(1)])
    assert.equal(sent.length, 0)
    assert.equal((await open(id)).status, 200)
    assert.equal(requests.length, 5)
  } finally {
    release()
  }
  await done
  await settle()
  assert.deepEqual(await scores(id), Array(20).fill(1))
  assert.equal(reports().length, 1)
})

test('when every group fails there is one alert, and it names the credit problem', async t => {
  t.mock.method(console, 'error', () => {})
  behave = r => ({ ok: false, status: r.items[0].i === 8 ? 402 : 500, text: async () => 'made-up error' })
  await submit(await create(texts(20)), answered(20))
  await settle()
  assert.equal(alerts().length, 1)
  assert.match(alerts()[0], /נגמר הקרדיט/)
})

const jpeg = (size, fill) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, fill)])
const dataUrl = buf => `data:image/jpeg;base64,${buf.toString('base64')}`
const upload = (id, i, body) => call(`/a/${id}/photo/${i}`, { method: 'POST', headers: { cookie, 'content-type': 'image/jpeg' }, body })
const photos = n => range(0, n).map(i => ({ ...text(i), type: 'photo' }))

test('ten 1 MB photos are saved one by one, submitted and graded, each group with its own', async () => {
  const id = await create(photos(10))
  const files = range(0, 10).map(i => jpeg(1_000_000, i))
  for (const [i, file] of files.entries()) assert.equal((await upload(id, i, file)).status, 204)
  assert.equal((await submit(id, {})).status, 303)
  assert.deepEqual(await scores(id), Array(10).fill(1))
  assert.deepEqual(requests.map(r => r.images), [files.slice(0, 4), files.slice(4, 8), files.slice(8)].map(g => g.map(dataUrl)))
})

// A grader that cannot read the listed items.
const unreadable = (...bad) => r => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content: JSON.stringify(r.items.map(({ i }) => (bad.includes(i) ? { i, unreadable: true, feedback: 'made-up feedback' } : { i, score: 1, feedback: 'ok' }))) } }] }),
})
const page = async path => (await open(path)).text
const home = async () => (await call('/', { headers: { cookie } })).text
const homeRow = async id => (await home()).split(`href="/a/${id}"`)[1].split('</a>')[0]
// A submitted homework of photo questions, optionally with text questions after them.
async function sendPhotos(n, extra = []) {
  const id = await create([...photos(n), ...extra])
  for (const i of range(0, n)) await upload(id, i, jpeg(8, i))
  await submit(id, Object.fromEntries(extra.map((q, k) => [`q${n + k}`, 'made-up answer'])))
  await settle()
  return id
}

test('an unreadable photo is not scored 0, not final, and not graded again on opening', async t => {
  t.mock.method(console, 'error', () => {})
  behave = unreadable(0)
  const id = await sendPhotos(1, [text(1)])
  const got = await tool('get_assignment', { id })
  assert.deepEqual([got.score, got.waiting, got.scores, got.unreadable], [100, 1, [null, 1], [0]])
  const stats = (await tool('get_stats', {})).kids[0]
  assert.equal(stats.scores.find(a => a.waiting && a.score === 100).waiting, 1)
  assert.match(await homeRow(id), /צריך לצלם שוב/)
  assert.equal(reports().length, 1)
  assert.match(reports()[0], /ציון: 100 \(לא סופי, צריך לצלם שוב: 1\)/)
  assert.match(reports()[0], /📷 שאלה 1 · צריך לצלם שוב/)
  assert.ok(!reports()[0].includes('⏳'))

  requests = []
  t.mock.timers.tick(121_000)
  const html = await page(id)
  assert.equal(requests.length, 0)
  assert.match(html, /📷 צריך לצלם שוב/)
  assert.match(html, /הציון לא סופי · צריך לצלם שוב/)
  assert.ok(!html.includes('תשובה לדוגמה'))
})

test('opening the page sends only the answer that is really waiting', async t => {
  t.mock.method(console, 'error', () => {})
  const id = await create([...photos(4), text(4)])
  for (const i of range(0, 4)) await upload(id, i, jpeg(8, i))
  behave = r => (r.items[0].i === 4 ? failures['HTTP 500']() : unreadable(0)(r))
  await submit(id, { q4: 'made-up answer' })
  requests = []
  behave = () => {}
  t.mock.timers.tick(121_000)
  await open(id)
  assert.deepEqual(requests.map(indexes), [[4]])
  assert.deepEqual(await scores(id), [null, 1, 1, 1, 1])
})

test('when every photo is unreadable the page does not say it is being checked', async () => {
  behave = unreadable(0, 1)
  const id = await sendPhotos(2)
  assert.equal((await tool('get_assignment', { id })).score, null)
  const html = await page(id)
  assert.ok(!html.includes('התשובות בבדיקה'))
  assert.match(html, /<strong>צריך לצלם שוב<\/strong>/)
})

const retake = (id, i = 0, fill = 100) => upload(id, i, jpeg(8, fill))

test('a retake grades only that photo, then one final report goes out', async t => {
  t.mock.method(console, 'error', () => {})
  const id = await create([...photos(1), text(1)])
  await upload(id, 0, jpeg(8, 0))
  // One reply: the photo is unreadable and the text answer is left out, so it stays waiting.
  behave = () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '[{"i":0,"unreadable":true}]' } }] }) })
  await submit(id, { q1: 'made-up answer' })
  assert.deepEqual(await scores(id), [null, null])

  requests = []
  behave = () => {}
  assert.equal((await retake(id)).status, 204)
  assert.deepEqual(requests.map(indexes), [[0]])
  assert.deepEqual(requests[0].images, [dataUrl(jpeg(8, 100))])
  const got = await tool('get_assignment', { id })
  assert.deepEqual([got.scores, got.score, got.unreadable], [[1, null], 100, []])

  sent = []
  t.mock.timers.tick(121_000)
  await open(id)
  await settle()
  assert.equal(reports().length, 1)
  assert.ok(!reports()[0].includes('לא סופי'))
})

test('a retake can be unreadable again, and a graded photo cannot be replaced', async () => {
  behave = unreadable(0)
  const id = await sendPhotos(1)
  assert.equal((await retake(id)).status, 204)
  assert.deepEqual((await tool('get_assignment', { id })).unreadable, [0])
  behave = () => {}
  assert.equal((await retake(id, 0, 101)).status, 204)
  assert.deepEqual(await scores(id), [1])
  requests = []
  assert.equal((await retake(id, 0, 102)).status, 409)
  assert.equal(requests.length, 0)
  assert.equal((await call(`/a/${id}/photo/0`, { headers: { cookie } })).text, jpeg(8, 101).toString())
  assert.equal(reports().length, 2)
})

for (const [name, fail] of Object.entries({ ...failures, 'HTTP 402': () => ({ ok: false, status: 402, text: async () => 'made-up error' }) })) {
  test(`a retake whose grading fails with ${name} stays waiting and is tried again later`, async t => {
    t.mock.method(console, 'error', () => {})
    behave = unreadable(0)
    const id = await sendPhotos(1)
    behave = fail
    assert.equal((await retake(id)).status, 204)
    const got = await tool('get_assignment', { id })
    assert.deepEqual([got.scores, got.waiting, got.unreadable], [[null], 1, []])
    behave = () => {}
    requests = []
    t.mock.timers.tick(121_000)
    await open(id)
    assert.deepEqual(requests.map(indexes), [[0]])
    assert.deepEqual(await scores(id), [1])
  })
}

// Holds every grader reply until it is released.
function hold() {
  const release = []
  behave = () => new Promise(resolve => release.push(resolve))
  return release
}
const until = async n => {
  for (let k = 0; k < 100 && requests.length < n; k++) await settle()
  assert.equal(requests.length, n)
}

test('two retakes answered in reverse order keep both grades', async () => {
  behave = unreadable(0, 1)
  const id = await sendPhotos(2)
  requests = []
  sent = []
  const release = hold()
  const first = retake(id, 0)
  await until(1)
  const second = retake(id, 1)
  await until(2)
  assert.equal((await retake(id, 0)).status, 409)
  // Opening the page meanwhile does not send them again.
  await open(id)
  assert.equal(requests.length, 2)
  release[1]()
  assert.equal((await second).status, 204)
  assert.deepEqual(await scores(id), [null, 1])
  release[0]()
  assert.equal((await first).status, 204)
  await settle()
  assert.deepEqual(await scores(id), [1, 1])
  assert.equal(reports().length, 1)
})

test('a retake while another group is still being graded overwrites nothing', async () => {
  const id = await create(photos(8))
  for (const i of range(0, 8)) await upload(id, i, jpeg(8, i))
  let release
  const held = new Promise(resolve => { release = resolve })
  behave = async r => {
    if (r.items[0].i === 4) await held
    else return unreadable(0)(r)
  }
  const done = submit(id, {})
  await until(2)
  await settle()
  behave = () => {}
  assert.equal((await retake(id)).status, 204)
  assert.deepEqual(await scores(id), [1, 1, 1, 1, null, null, null, null])
  assert.equal(reports().length, 0)
  release()
  await done
  await settle()
  assert.deepEqual(await scores(id), Array(8).fill(1))
  assert.equal(reports().length, 1)
})

test('the result page offers the retake, and reloads once it is saved', async () => {
  behave = unreadable(0)
  const id = await sendPhotos(1)
  const html = await page(id)
  assert.ok(html.includes(`data-url="/a/${id}/photo/0" data-busy="בודקים את התמונה…" data-reload`))
  assert.match(html, /<script>[\s\S]*querySelectorAll\('\.photo'\)/)
})
