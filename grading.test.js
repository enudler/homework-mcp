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
