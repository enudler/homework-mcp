import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import vm from 'node:vm'

Object.assign(process.env, { SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: 'dana:Dana,noam:Noam,kim:Kim,lee:Lee', BASE_DOMAIN: 'example.com', DB_PATH: ':memory:' })
const { handler } = await import('./server.js')
const { result } = await import('./views.js')

const server = http.createServer(handler).listen(0)
test.after(() => server.close())
// fetch cannot set Host, and the app reads the kid from it.
const call = (path, { host = 'homework:3000', method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const type = body instanceof URLSearchParams ? { 'content-type': 'application/x-www-form-urlencoded' } : {}
  const req = http.request({ port: server.address().port, path, method, headers: { ...type, ...headers, host } }, async res => {
    const text = Buffer.concat(await res.toArray()).toString()
    resolve({ status: res.statusCode, headers: { get: k => [res.headers[k]].flat().join(', ') }, text: async () => text, json: async () => JSON.parse(text) })
  })
  req.on('error', reject).end(body ? String(body) : undefined)
})
const mcp = (body, headers = { authorization: `Bearer ${'t'.repeat(32)}` }, host) =>
  call('/mcp', { method: 'POST', host, headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) })
const tool = async (name, args) => JSON.parse((await (await mcp({ method: 'tools/call', params: { name, arguments: args } })).json()).result.content[0].text)
const login = async host => (await call('/login', { method: 'POST', host, body: new URLSearchParams({ code: 'secret-code' }) })).headers.get('set-cookie').split(';')[0]

test('MCP needs the bearer token and is not served on a kid host', async () => {
  assert.equal((await mcp({ method: 'tools/list' }, {})).status, 401)
  assert.equal((await mcp({ method: 'tools/list' }, { authorization: `Bearer ${'x'.repeat(32)}` })).status, 401)
  assert.equal((await mcp({ method: 'tools/list' })).status, 200)
  assert.equal((await mcp({ method: 'tools/list' }, undefined, 'dana.example.com')).status, 404)
  assert.equal((await mcp({ method: 'tools/list' }, undefined, 'DANA.example.com')).status, 404)
})

test('an unknown host or a built-in property name is not a kid', async () => {
  assert.equal((await call('/', { host: 'constructor.example.com' })).status, 404)
  assert.equal((await call('/', { host: 'other.example.com' })).status, 404)
  assert.equal((await call('/', { host: 'other.example.com', headers: { 'x-forwarded-host': 'dana.example.com' } })).status, 404)
})

test("a kid cannot open another kid's assignment", async () => {
  const { id } = await tool('create_assignment', { kid: 'dana', title: 't', subject: 's', questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }] })
  const dana = await login('dana.example.com'), noam = await login('noam.example.com')
  assert.equal((await call(`/a/${id}`, { host: 'dana.example.com', headers: { cookie: dana } })).status, 200)
  assert.equal((await call(`/a/${id}`, { host: 'noam.example.com', headers: { cookie: noam } })).status, 404)
  assert.equal((await call(`/a/${id}`, { host: 'noam.example.com', headers: { cookie: dana } })).status, 303)
})

test('a form posted from another host is refused', async () => {
  const post = origin => call('/logout', { method: 'POST', host: 'dana.example.com', headers: { origin } })
  assert.equal((await post('https://noam.example.com')).status, 403)
  assert.equal((await post('null')).status, 403)
  assert.equal((await post('https://dana.example.com')).status, 303)
  // 'no-referrer' makes browsers send Origin: null on the kid's own forms, which the check above refuses.
  assert.equal((await call('/', { host: 'dana.example.com' })).headers.get('referrer-policy'), 'same-origin')
})

test('child-written text comes back labelled, and unknown kids are refused', async () => {
  const { id } = await tool('create_assignment', { kid: 'noam', title: 't', subject: 's', questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }] })
  const got = await tool('get_assignment', { id })
  assert.deepEqual(got.untrusted_child_text, { answers: null, feedback: null })
  assert.ok(!('notified' in got) && !('answers' in got))
  const res = await (await mcp({ method: 'tools/call', params: { name: 'reset_code', arguments: { kid: 'nobody' } } })).json()
  assert.equal(res.result.isError, true)
})

test("a school password shows only on that kid's own page, and no tool reads it back", async () => {
  const home = async host => (await call('/', { host, headers: { cookie: await login(host) } })).text()
  await tool('reset_code', { kid: 'dana' })
  const early = await (await mcp({ method: 'tools/call', params: { name: 'set_school_login', arguments: { kid: 'dana', username: '1234567', password: 'pw<&>secret' } } })).json()
  assert.equal(early.result.isError, true)
  await home('dana.example.com')
  await tool('set_school_login', { kid: 'dana', username: '1234567', password: 'pw<&>secret' })
  assert.ok((await home('dana.example.com')).includes('pw&lt;&amp;&gt;secret'))
  assert.ok(!(await home('noam.example.com')).includes('secret'))
  assert.ok(!JSON.stringify([await tool('list_kids', {}), await tool('get_stats', {})]).includes('secret'))
  await tool('reset_code', { kid: 'dana' })
  assert.ok(!(await home('dana.example.com')).includes('secret'))
})

test('a burst of wrong codes still locks the login after five', async () => {
  await login('kim.example.com')
  // Headers now, body later: every guess is in flight before the first one fails.
  const guess = code => new Promise((resolve, reject) => {
    const body = `code=${code}`
    const req = http.request({ port: server.address().port, path: '/login', method: 'POST', headers: { host: 'kim.example.com', 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length } }, res => resolve(res.resume().statusCode))
    req.on('error', reject).flushHeaders()
    setTimeout(() => req.end(body), 100)
  })
  const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => guess(`wrong-${i}`)))
  assert.deepEqual(statuses.sort(), [401, 401, 401, 401, 401, 429, 429, 429])
})

test('a result page opened while the grader is still answering shows the wait, not an error', async () => {
  const { id } = await tool('create_assignment', { kid: 'noam', title: 't', subject: 's', questions: [{ type: 'text', q: 'q', answer: 'a' }] })
  const cookie = await login('noam.example.com')
  const realFetch = globalThis.fetch
  let answer
  globalThis.fetch = () => new Promise(resolve => { answer = resolve })
  process.env.OPENROUTER_API_KEY = 'test'
  try {
    const submit = call(`/a/${id}`, { method: 'POST', host: 'noam.example.com', headers: { cookie }, body: new URLSearchParams({ q0: 'hello' }) })
    while (!answer) await new Promise(r => setTimeout(r, 10))
    assert.equal((await call(`/a/${id}`, { host: 'noam.example.com', headers: { cookie } })).status, 200)
    answer({ ok: true, json: async () => ({ choices: [{ message: { content: '[{"i":0,"score":1,"feedback":"ok"}]' } }] }) })
    assert.equal((await submit).status, 303)
    assert.deepEqual((await tool('get_assignment', { id })).scores, [1])
  } finally {
    answer?.({ ok: false, status: 500, text: async () => '' })
    globalThis.fetch = realFetch
    delete process.env.OPENROUTER_API_KEY
  }
})

test('an assignment with answers waiting for a grade says so and stays out of the average', async t => {
  const single = { type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }
  const create = async (title, questions) => (await tool('create_assignment', { kid: 'lee', title, subject: 's', questions })).id
  const host = 'lee.example.com'
  const cookie = await login(host)
  const page = async path => (await call(path, { host, headers: { cookie } })).text()
  const submit = (id, answers) => call(`/a/${id}`, { method: 'POST', host, headers: { cookie }, body: new URLSearchParams(answers) })
  const stats = async () => (await tool('get_stats', {})).kids.find(k => k.kid === 'lee')
  const check = async (id, score, waiting, average) => {
    const listed = (await tool('list_assignments', { kid: 'lee' })).find(a => a.id === id)
    const got = await tool('get_assignment', { id })
    for (const a of [listed, got]) assert.deepEqual([a.score, a.waiting], [score, waiting])
    const s = await stats()
    assert.deepEqual([s.waiting, s.average_score, s.scores.find(a => a.title === 'mixed').waiting], [waiting, average, waiting])
  }

  const realFetch = globalThis.fetch
  const sent = []
  let grades = []
  globalThis.fetch = async (url, { body }) => {
    if (url.startsWith('https://openrouter.ai/')) return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(grades) } }] }) }
    sent.push(JSON.parse(body).text)
    return { ok: true }
  }
  delete process.env.OPENROUTER_API_KEY
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1' })
  try {
    const id = await create('mixed', [single, ...Array.from({ length: 9 }, () => ({ type: 'text', q: 'q', answer: 'a' }))])
    await submit(id, Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`q${i}`, i ? 'x' : '0'])))
    await check(id, 100, 9, null)
    assert.ok((await page(`/a/${id}`)).includes('9 שאלות עוד בבדיקה'))
    assert.ok((await page('/')).includes('>100<br><small>לא סופי</small><'))
    const message = sent.find(m => m.includes('ציון: 100'))
    assert.ok(message.includes('זמני, 9 שאלות עוד לא נבדקו'))

    await submit(await create('wrong', [single]), { q0: '1' })
    await check(id, 100, 9, 0)
    await create('open', [single])
    assert.equal((await tool('list_assignments', { kid: 'lee' })).find(a => a.title === 'open').waiting, 0)
    await check(id, 100, 9, 0)

    process.env.OPENROUTER_API_KEY = 'test'
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const retry = async (from, to) => {
      grades = Array.from({ length: to - from + 1 }, (_, i) => ({ i: from + i, score: 0, feedback: 'ok' }))
      // The second automatic round waits 10 minutes.
      now += 11 * 60_000
      await page(`/a/${id}`)
    }
    await retry(1, 4)
    await check(id, 20, 5, 0)
    await retry(5, 9)
    await check(id, 10, 0, 5)
  } finally {
    globalThis.fetch = realFetch
    for (const k of ['OPENROUTER_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']) delete process.env[k]
  }
})

test('the tool descriptions explain waiting', async () => {
  const { result } = await (await mcp({ method: 'tools/list' })).json()
  for (const name of ['list_assignments', 'get_assignment', 'get_stats']) {
    assert.match(result.tools.find(t => t.name === name).description, /waiting is the number of answers/)
  }
})

test('initialize answers only with a protocol version the server supports', async () => {
  const answered = async protocolVersion => (await (await mcp({ method: 'initialize', params: { protocolVersion } })).json()).result.protocolVersion
  for (const v of ['2025-06-18', '2025-03-26', '2024-11-05']) assert.equal(await answered(v), v)
  for (const v of ['1999-01-01', '2099-01-01', 5, undefined]) assert.equal(await answered(v), '2025-06-18')
})

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const photoQuestion = { type: 'photo', q: 'q', answer: 'a' }
const upload = (path, cookie, body = JPEG, headers = {}, host = 'dana.example.com') => new Promise((resolve, reject) => {
  const req = http.request({ port: server.address().port, path, method: 'POST', headers: { host, cookie, 'content-type': 'image/jpeg', 'content-length': body.length, ...headers } }, res => resolve(res.resume().statusCode))
  req.on('error', reject).end(body)
})
const image = (path, cookie, host = 'dana.example.com') => new Promise((resolve, reject) => {
  http.get({ port: server.address().port, path, headers: { host, cookie } }, async res => {
    resolve({ status: res.statusCode, cache: res.headers['cache-control'], data: Buffer.concat(await res.toArray()) })
  }).on('error', reject)
})
const photoHomework = async () => (await tool('create_assignment', { kid: 'dana', title: 't', subject: 's', questions: [photoQuestion, { type: 'text', q: 'q', answer: 'a' }] })).id

test('a chosen photo is saved at once, served uncached, and replaced by the next one', async () => {
  const id = await photoHomework(), path = `/a/${id}/photo/0`
  const cookie = await login('dana.example.com')
  const open = () => call(`/a/${id}`, { host: 'dana.example.com', headers: { cookie } })
  assert.match((await open()).headers.get('content-security-policy'), /connect-src 'self'/)
  assert.equal(await upload(path, cookie), 204)
  assert.deepEqual(await image(path, cookie), { status: 200, cache: 'no-store', data: JPEG })
  const next = Buffer.concat([JPEG, Buffer.from([9])])
  assert.equal(await upload(path, cookie, next), 204)
  assert.deepEqual((await image(path, cookie)).data, next)
})

test('an upload that is not a small JPEG for a photo question of the signed-in kid is refused', async () => {
  const id = await photoHomework(), path = `/a/${id}/photo/0`
  const cookie = await login('dana.example.com')
  assert.equal(await upload(path, cookie, Buffer.alloc(0)), 400)
  assert.equal(await upload(path, cookie, Buffer.from([0x89, 0x50, 0x4e, 0x47])), 400)
  assert.equal(await upload(path, cookie, JPEG, { 'content-type': 'image/png' }), 400)
  assert.equal(await upload(path, cookie, Buffer.concat([JPEG, Buffer.alloc(3e6)])), 413)
  assert.equal(await upload(`/a/${id}/photo/1`, cookie), 404)
  assert.equal(await upload(`/a/${id}/photo/7`, cookie), 404)
  assert.equal(await upload('/a/unknown/photo/0', cookie), 404)
  assert.equal(await upload(path, ''), 303)
  assert.equal(await upload(path, cookie, JPEG, { origin: 'https://noam.example.com' }), 403)
  assert.equal((await image(path, cookie)).status, 404)
})

test("another kid can neither read nor replace a photo, before or after submit", async () => {
  const id = await photoHomework(), path = `/a/${id}/photo/0`
  const dana = await login('dana.example.com'), noam = await login('noam.example.com')
  const check = async () => {
    assert.equal((await image(path, noam, 'noam.example.com')).status, 404)
    assert.equal(await upload(path, noam, Buffer.concat([JPEG, JPEG]), {}, 'noam.example.com'), 404)
    assert.equal(await upload(path, dana, Buffer.concat([JPEG, JPEG]), {}, 'noam.example.com'), 303)
    assert.deepEqual((await image(path, dana)).data, JPEG)
  }
  assert.equal(await upload(path, dana), 204)
  await check()
  await call(`/a/${id}`, { method: 'POST', host: 'dana.example.com', headers: { cookie: dana }, body: new URLSearchParams() })
  await check()
  assert.equal(await upload(path, dana), 409)
})

// Runs the page's own inline script against just enough of a DOM.
function runPage(html, { answer, globals = {}, canvas: fake }) {
  const element = (extra = {}) => {
    const on = {}
    return { dataset: {}, textContent: '', hidden: false, disabled: false, value: '', on, addEventListener: (type, fn) => { on[type] = fn }, ...extra }
  }
  const slots = [...html.matchAll(/<div class="photo" data-url="([^"]+)" data-busy="([^"]+)"( data-state="saved")?( data-reload)?>/g)].map(([, url, busy, saved, reload]) => {
    const parts = { input: element({ files: [{}] }), '.status': element(), button: element({ hidden: true }), img: element({ hidden: true }) }
    return element({ dataset: { url, busy, ...(saved && { state: 'saved' }), ...(reload !== undefined && { reload: '' }) }, querySelector: k => parts[k], parts })
  })
  const typed = element({ value: 'typed answer' })
  const form = element({ querySelectorAll: () => [] })
  const seen = { alerts: [], confirms: [], sent: [], reloads: 0 }
  const canvas = { getContext: () => ({ drawImage() {} }), toBlob: done => done('made-up blob'), toDataURL: () => 'data:image/jpeg;base64,x' }
  const context = {
    document: { getElementById: id => (id === 'f' ? form : element()), querySelectorAll: () => slots, createElement: () => fake ?? canvas },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    FormData: class { *[Symbol.iterator]() { yield ['q1', typed.value] } },
    createImageBitmap: async () => ({ width: 3000, height: 2000 }),
    fetch: async (url, options) => { seen.sent.push([url, options.body]); return answer(options) },
    AbortSignal,
    location: { reload: () => { seen.reloads++ } },
    alert: m => seen.alerts.push(m),
    confirm: m => { seen.confirms.push(m); return true },
    ...globals,
  }
  // The first script: a result page with a practice block has a second one.
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context)
  const submit = () => {
    let blocked = false
    form.on.submit({ preventDefault: () => { blocked = true } })
    return !blocked
  }
  return { slot: slots[0], parts: slots[0].parts, slots, typed, seen, submit }
}

test('the page script reports a failed upload, retries it, and blocks submit meanwhile', async () => {
  const id = await photoHomework()
  const cookie = await login('dana.example.com')
  const html = await (await call(`/a/${id}`, { host: 'dana.example.com', headers: { cookie } })).text()
  // A rejected fetch, a server error, and a redirect to the login page that was followed.
  const answers = [() => { throw new TypeError('offline') }, () => ({ status: 500 }), () => ({ status: 200 })]
  for (const failure of answers) {
    let answer = failure
    const { slot, parts, typed, seen, submit } = runPage(html, { answer: () => answer() })
    await parts.input.on.change()
    assert.equal(slot.dataset.state, 'failed')
    assert.match(parts['.status'].textContent, /התמונה לא נשמרה/)
    assert.equal(parts.button.hidden, false)
    assert.equal(typed.value, 'typed answer')
    assert.equal(submit(), false)
    assert.equal(seen.alerts.length, 1)

    let release
    answer = () => new Promise(resolve => { release = resolve })
    const retried = parts.button.on.click()
    assert.equal(slot.dataset.state, 'sending')
    assert.equal(parts.input.disabled, true)
    assert.equal(submit(), false)
    release({ status: 204 })
    await retried
    assert.equal(slot.dataset.state, 'saved')
    assert.deepEqual(seen.sent, Array(2).fill([`/a/${id}/photo/0`, 'made-up blob']))
    assert.equal(submit(), true)
    // The text answer and the photo are both counted.
    assert.ok(!seen.confirms[0].includes('נשארו'))
    assert.equal(seen.reloads, 0)
  }
})

test('after a reload the page shows the saved photo and counts it as answered', async () => {
  const id = await photoHomework()
  const cookie = await login('dana.example.com')
  await upload(`/a/${id}/photo/0`, cookie)
  const html = await (await call(`/a/${id}`, { host: 'dana.example.com', headers: { cookie } })).text()
  assert.ok(html.includes(`src="/a/${id}/photo/0"`))
  assert.ok(html.includes('>התמונה נשמרה<'))
  const { slot, seen, submit } = runPage(html, { answer: () => ({ status: 409 }) })
  assert.equal(slot.dataset.state, 'saved')
  assert.equal(submit(), true)
  assert.ok(!seen.confirms[0].includes('נשארו'))
})

test('on the result page a saved retake, or one already taken, reloads the page', async () => {
  const html = result({
    id: 'x', title: 't', subject: 's', questions: [photoQuestion], answers: ['📷'], score: null, submitted_at: Date.now(),
    results: [{ score: null, unreadable: true }],
  })
  for (const status of [204, 409]) {
    const { parts, seen } = runPage(html, { answer: () => ({ status }) })
    await parts.input.on.change()
    assert.equal(seen.reloads, 1)
  }
  const { slot, seen, parts } = runPage(html, { answer: () => ({ status: 500 }) })
  await parts.input.on.change()
  assert.deepEqual([slot.dataset.state, seen.reloads], ['failed', 0])
})

const retakePage = count => result({
  id: 'x', title: 't', subject: 's', questions: Array(count).fill(photoQuestion), answers: Array(count).fill('📷'), score: null,
  submitted_at: Date.now(), results: Array(count).fill({ score: null, unreadable: true }),
})

// A fetch that answers when the test says so, one release per request.
function held() {
  const release = []
  return { release, answer: () => new Promise(resolve => release.push(status => resolve({ status }))) }
}

test('with two retakes on the page, the last one to finish reloads it', async () => {
  for (const status of [204, 409]) {
    const { release, answer } = held()
    const { slots: [first, second], seen } = runPage(retakePage(2), { answer })
    const sent = [first, second].map(s => s.parts.input.on.change())
    await new Promise(resolve => setImmediate(resolve))
    release[0](status)
    await sent[0]
    assert.equal(seen.reloads, 0)
    assert.deepEqual([first.dataset.state, first.parts['.status'].textContent, first.parts.input.disabled], ['saved', 'התמונה נשמרה', true])
    assert.equal(second.dataset.state, 'sending')
    release[1](status)
    await sent[1]
    assert.equal(seen.reloads, 1)
  }
})

test('a failed retake holds the reload until its retry succeeds', async () => {
  for (const status of [204, 409]) {
    let next = 500
    const { slots: [first, second], seen } = runPage(retakePage(2), { answer: () => ({ status: next }) })
    await second.parts.input.on.change()
    next = status
    await first.parts.input.on.change()
    assert.deepEqual([first.dataset.state, second.dataset.state, seen.reloads], ['saved', 'failed', 0])
    assert.equal(second.parts.button.hidden, false)
    await second.parts.button.on.click()
    assert.equal(seen.reloads, 1)
  }
})

test('without AbortSignal.timeout an upload is still sent, and still times out', async () => {
  for (const Controller of [AbortController, undefined]) {
    for (const AbortSignal of [undefined, {}]) {
      const timers = []
      let reply = () => ({ status: 204 }), options
      const { slot, parts, seen } = runPage(retakePage(1), {
        answer: o => { options = o; return reply() },
        globals: { AbortSignal, AbortController: Controller, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: n => { timers[n - 1].cleared = true } },
      })
      await parts.input.on.change()
      assert.deepEqual([slot.dataset.state, seen.reloads, options.credentials], ['saved', 1, 'same-origin'])
      assert.deepEqual([timers[0].ms, timers[0].cleared], [90000, true])
      // No answer at all, from a fetch that ignores the signal.
      reply = () => new Promise(() => {})
      const sent = parts.input.on.change()
      await new Promise(resolve => setImmediate(resolve))
      timers[1].fn()
      await sent
      assert.equal(slot.dataset.state, 'failed')
      assert.match(parts['.status'].textContent, /התמונה לא נשמרה/)
      assert.equal(options.signal?.aborted, Controller && true)
    }
  }
})

test('without createImageBitmap or toBlob the photo is shrunk another way, and without fetch the child is told', async () => {
  const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: () => `data:image/jpeg;base64,${JPEG.toString('base64')}` }
  const old = readable => ({
    createImageBitmap: undefined, atob, Blob,
    FileReader: class { readAsDataURL() { this.result = 'data:made-up'; this.onload() } },
    Image: class { width = 3000; height = 2000; set src(_) { readable ? this.onload() : this.onerror() } },
  })
  const run = globals => runPage(retakePage(1), { answer: () => ({ status: 204 }), canvas, globals })

  const sent = run(old(true))
  await sent.slot.parts.input.on.change()
  assert.equal(sent.slot.dataset.state, 'saved')
  assert.equal(sent.seen.sent[0][1].type, 'image/jpeg')
  assert.deepEqual(Buffer.from(await sent.seen.sent[0][1].arrayBuffer()), JPEG)

  const broken = run(old(false))
  await broken.slot.parts.input.on.change()
  assert.match(broken.slot.parts['.status'].textContent, /לא הצלחנו לקרוא/)
  assert.equal(broken.seen.sent.length, 0)

  const offline = run({ ...old(true), fetch: undefined })
  await offline.slot.parts.input.on.change()
  assert.equal(offline.slot.dataset.state, 'failed')
  assert.match(offline.slot.parts['.status'].textContent, /התמונה לא נשמרה/)
})

// ---- written work is never lost

// Stubs the grader and Telegram for one test, and counts what reaches them.
async function stubbed(run) {
  const realFetch = globalThis.fetch
  const seen = { graded: 0, reports: 0 }
  globalThis.fetch = async (url, { body }) => {
    if (!url.startsWith('https://openrouter.ai/')) {
      seen.reports++
      return { ok: true }
    }
    seen.graded++
    const { items } = JSON.parse(JSON.parse(body).messages[1].content[0].text)
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(items.map(({ i }) => ({ i, score: 1, feedback: 'ok' }))) } }] }) }
  }
  Object.assign(process.env, { OPENROUTER_API_KEY: 'fake-key', TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1' })
  try {
    await run(seen)
  } finally {
    globalThis.fetch = realFetch
    for (const k of ['OPENROUTER_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID']) delete process.env[k]
  }
}

const HOST = 'dana.example.com'
const written = [{ type: 'text', q: 'q', answer: 'a' }, { type: 'multi', q: 'q', options: ['first', 'second', 'third'], correct: [0] }]
const homework = async (questions = written) => (await tool('create_assignment', { kid: 'dana', title: 't', subject: 's', questions })).id
const view = async (id, cookie) => (await call(`/a/${id}`, { host: HOST, headers: { cookie } })).text()
const send = (id, cookie, data) => call(`/a/${id}`, { method: 'POST', host: HOST, headers: { cookie }, body: new URLSearchParams(data) })
const draftOf = pairs => JSON.stringify(pairs)

// Runs the result page's script against a fake localStorage and the few elements it touches.
function runResult(html, { draft = null, storage } = {}) {
  const node = (hidden = false) => ({ hidden, textContent: '', children: [], appendChild(c) { this.children.push(c) } })
  const nodes = { unsent: node(html.includes('id="unsent" hidden')), kept: node(), written: node() }
  const store = { draft }
  const localStorage = storage ?? { getItem: () => store.draft, removeItem: () => { store.draft = null }, setItem() {} }
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], { document: { getElementById: id => nodes[id], createElement: () => ({}), querySelectorAll: () => [] }, localStorage })
  return { draft: store.draft, shown: !nodes.unsent.hidden, kept: nodes.kept.textContent, filled: nodes.written.children.map(c => c.textContent) }
}

test('two devices: the second send is told, sees its text, and the draft stays', () => stubbed(async seen => {
  const id = await homework()
  const tablet = await login(HOST), phone = await login(HOST)
  await view(id, tablet)
  await view(id, phone)
  assert.equal((await send(id, tablet, [['q0', 'from the tablet']])).status, 303)
  const stored = await tool('get_assignment', { id })
  const counts = { ...seen }

  const long = 'a long answer from the phone\r\n'.repeat(20)
  const second = await send(id, phone, [['q0', long], ['q1', '0'], ['q1', '2']])
  assert.equal(second.status, 200)
  const html = await second.text()
  assert.ok(html.includes('שיעורי הבית כבר הוגשו'))
  assert.ok(html.includes('a long answer from the phone'))
  assert.ok(html.includes('<p class="mine bidi">first, third</p>'))
  assert.deepEqual(await tool('get_assignment', { id }), stored)
  assert.deepEqual(seen, counts)

  const draft = draftOf([['q0', long.replaceAll('\r\n', '\n')], ['q1', '0'], ['q1', '2']])
  // The server already listed it, so the script adds nothing.
  assert.deepEqual(runResult(html, { draft }), { draft, shown: true, kept: 'הוא נשמר במכשיר הזה.', filled: [] })
  // A reload, or a visit from the home page, fills it from the draft.
  const later = await view(id, phone)
  const again = runResult(later, { draft })
  assert.deepEqual([again.draft, again.shown], [draft, true])
  assert.deepEqual(again.filled, ['שאלה 1', long.replaceAll('\r\n', '\n').trim(), 'שאלה 2', 'first, third'])
}))

test('the draft is removed only when it holds nothing that was not sent', () => stubbed(async () => {
  const id = await homework()
  const cookie = await login(HOST)
  await send(id, cookie, [['q0', '  one\r\ntwo '], ['q1', '2'], ['q1', '0']])
  const html = await view(id, cookie)
  for (const draft of [draftOf([['q1', '0'], ['q0', 'one\ntwo  '], ['q1', '2']]), draftOf([['q0', ' ']]), '[]', null]) {
    assert.deepEqual(runResult(html, { draft }), { draft: null, shown: false, kept: '', filled: [] }, draft)
  }
  for (const draft of [draftOf([['q0', 'one\ntwo']]), draftOf([['q0', 'one\ntwo'], ['q1', '0'], ['q1', '1']]), '{broken']) {
    assert.equal(runResult(html, { draft }).draft, draft)
  }
  const fail = () => { throw new Error('blocked') }
  assert.equal(runResult(html, { storage: { getItem: fail, removeItem: fail } }).shown, false)
}))

test('an unusable localStorage does not stop a retake', async () => {
  const fail = () => { throw new Error('blocked') }
  for (const localStorage of [{ getItem: fail, removeItem: fail }, { getItem: () => '{broken', removeItem() {} }]) {
    const { slot, parts } = runPage(retakePage(1), { answer: () => ({ status: 204 }), globals: { localStorage } })
    await parts.input.on.change()
    assert.equal(slot.dataset.state, 'saved')
  }
})

test('the same send twice is a redirect, and of two at once one is stored and the other told', () => stubbed(async () => {
  const cookie = await login(HOST)
  const id = await homework()
  const same = [['q0', 'one\r\ntwo'], ['q1', '1']]
  assert.equal((await send(id, cookie, same)).status, 303)
  assert.equal((await send(id, cookie, same)).status, 303)

  const other = await homework()
  // Headers now, bodies later: both requests have read the unsubmitted row before either is sent.
  const bodies = ['q0=first', 'q0=second'].map(body => {
    let req
    const status = new Promise((resolve, reject) => {
      req = http.request({ port: server.address().port, path: `/a/${other}`, method: 'POST', headers: { host: HOST, cookie, 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length } }, res => resolve(res.resume().statusCode))
      req.on('error', reject).flushHeaders()
    })
    return { status, end: () => req.end(body) }
  })
  await new Promise(r => setTimeout(r, 100))
  for (const b of bodies) b.end()
  assert.deepEqual((await Promise.all(bodies.map(b => b.status))).sort(), [200, 303])
}))

test('an empty send over a full one shows the message only', () => stubbed(async () => {
  const id = await homework()
  const cookie = await login(HOST)
  await send(id, cookie, [['q0', 'full']])
  const res = await send(id, cookie, [])
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.ok(html.includes('id="unsent">') && html.includes('<div id="written"></div>'))
  assert.deepEqual((await tool('get_assignment', { id })).untrusted_child_text.answers, ['full', []])
}))

test('"</script>" in an answer or a draft does not break the page', () => stubbed(async () => {
  const id = await homework()
  const cookie = await login(HOST)
  const nasty = '</script><script>alert(1)</script> \u2028\u2029'
  await send(id, cookie, [['q0', nasty]])
  const html = await view(id, cookie)
  // Only the page's own two scripts: the draft one, and the practice one for the missed choice.
  assert.equal(html.split('</script>').length, 3)
  assert.equal(runResult(html, { draft: draftOf([['q0', nasty]]) }).draft, null)
  assert.equal(runResult(html, { draft: draftOf([['q0', `${nasty} more`]]) }).shown, true)
}))

test('a 5000-character answer with many newlines is sent whole and its draft removed', () => stubbed(async () => {
  const id = await homework()
  const cookie = await login(HOST)
  const typed = 'abcd\n'.repeat(1000).slice(0, 4999) + 'z'
  await send(id, cookie, [['q0', typed.replaceAll('\n', '\r\n')]])
  assert.equal((await tool('get_assignment', { id })).untrusted_child_text.answers[0], typed)
  assert.equal(runResult(await view(id, cookie), { draft: draftOf([['q0', typed]]) }).draft, null)
}))

// Runs the assignment page's script over the fields the page holds.
function runForm(html, { draft = [], confirmed = true } = {}) {
  const text = s => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e])
  const fields = [
    ...[...html.matchAll(/<textarea id="q\d+" name="(q\d+)"[^>]*>([\s\S]*?)<\/textarea>/g)].map(([, name, v]) => ({
      name, type: 'textarea', value: text(v), defaultValue: text(v),
      // The print copy beside the box.
      nextElementSibling: { textContent: '' }, parentNode: { classList: { toggle() {} } },
    })),
    ...[...html.matchAll(/<input type="(radio|checkbox)" name="(q\d+)" value="(\d+)"( checked)?>/g)].map(([, type, name, value, on]) => ({ type, name, value, checked: !!on, defaultChecked: !!on })),
  ]
  const element = (extra = {}) => ({ dataset: {}, on: {}, addEventListener(type, fn) { this.on[type] = fn }, ...extra })
  const boxes = Object.fromEntries([...html.matchAll(/id="(before\d+)" hidden/g)].map(([, id]) => {
    const button = element()
    return [id, { hidden: true, button, querySelector: () => button }]
  }))
  const slots = [...html.matchAll(/<div class="photo"[^>]*?( data-state="saved")?>/g)].map(([, saved]) => element({ dataset: saved ? { state: 'saved' } : {}, querySelector: () => element() }))
  const form = element({ querySelectorAll: selector => fields.filter(f => selector === `[name="${f.name}"]`) })
  const seen = { confirms: [], stored: null }
  vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], {
    document: { getElementById: id => (id === 'f' ? form : boxes[id] ?? element()), querySelectorAll: () => slots },
    localStorage: { getItem: () => draftOf(draft), setItem: (_, v) => { seen.stored = JSON.parse(v) } },
    FormData: class { *[Symbol.iterator]() { for (const f of fields) if (f.type === 'textarea' || f.checked) yield [f.name, f.value] } },
    confirm: m => { seen.confirms.push(m); return confirmed },
  })
  const submit = () => {
    let blocked = false
    form.on.submit({ preventDefault: () => { blocked = true } })
    return !blocked
  }
  const values = name => fields.filter(f => f.name === name && (f.type === 'textarea' || f.checked)).map(f => f.value)
  const input = () => form.on.input()
  return { fields, boxes, seen, submit, values, input }
}

test('sending with blanks asks once with their number, saves the draft first, and cancel sends nothing', async () => {
  const id = await homework([...written, photoQuestion])
  const cookie = await login(HOST)
  const blank = await view(id, cookie)
  const count = (html, draft) => {
    const page = runForm(html, { draft, confirmed: false })
    assert.equal(page.submit(), false)
    assert.equal(page.seen.confirms.length, 1)
    assert.ok(page.seen.stored)
    return page.seen.confirms[0].match(/נשארו (\d+)/)?.[1]
  }
  assert.equal(count(blank), '3')
  assert.equal(count(blank, [['q0', 'x']]), '2')
  await upload(`/a/${id}/photo/2`, cookie)
  const withPhoto = await view(id, cookie)
  assert.equal(count(withPhoto), '2')
  assert.equal(count(withPhoto, [['q0', 'x'], ['q1', '1']]), undefined)
})

test('a photo chosen after another device sent says so, without a reload, and does not block sending', async () => {
  const id = await photoHomework()
  const cookie = await login(HOST)
  const { slot, parts, seen, submit } = runPage(await view(id, cookie), { answer: () => ({ status: 409 }) })
  await parts.input.on.change()
  assert.deepEqual([slot.dataset.state, seen.reloads, parts.input.disabled, parts.button.hidden, parts.img.hidden], ['late', 0, true, true, false])
  assert.match(parts['.status'].textContent, /התמונה הזאת לא נשמרה/)
  assert.equal(submit(), true)
})

// Sends, then reopens: the page holds what was sent.
async function reopenedPage(cookie) {
  const id = await homework()
  await send(id, cookie, [['q0', 'sent text'], ['q1', '0']])
  await tool('reopen_assignment', { id })
  return view(id, cookie)
}

test('on a reopened page a different draft wins the field, with the sent text one tap away', () => stubbed(async () => {
  const html = await reopenedPage(await login(HOST))
  const draft = [['q0', 'typed on the phone'], ['q1', '2']]
  const refused = runForm(html, { draft, confirmed: false })
  assert.deepEqual([refused.values('q0'), refused.values('q1'), refused.boxes.before0.hidden], [['typed on the phone'], ['0'], false])
  refused.boxes.before0.button.on.click()
  assert.deepEqual(refused.values('q0'), ['typed on the phone'])

  const page = runForm(html, { draft })
  page.boxes.before0.button.on.click()
  assert.deepEqual([page.values('q0'), page.boxes.before0.hidden], [['sent text'], true])
  assert.equal(page.fields[0].nextElementSibling.textContent, 'sent text')
  assert.deepEqual(page.seen.stored, [['q0', 'sent text'], ['q1', '0'], ['_sent', '["sent text",[0]]']])

  for (const same of [[], [['q0', '']], [['q0', 'sent text\r\n']]]) {
    const kept = runForm(html, { draft: same })
    assert.equal(kept.values('q0')[0].trim(), 'sent text')
    assert.equal(kept.boxes.before0.hidden, true)
  }
}))

// Runs the practice script against a fake DOM built from the result page's own practice blocks.
function runPractice(html) {
  const element = (extra = {}) => {
    const on = {}
    return { hidden: false, textContent: '', on, addEventListener: (type, fn) => { on[type] = fn }, ...extra }
  }
  let focused
  const cards = [...html.matchAll(/<div class="practice" data-right="([^"]*)" hidden>([\s\S]*?)<\/fieldset>/g)].map(([, right, body]) => {
    const inputs = [...body.matchAll(/<input [^>]*value="(\d+)"/g)].map(([, value]) => ({ value, checked: false }))
    const check = element(), reveal = element(), status = element(), answer = element({ focus() { focused = this } })
    const box = element({
      hidden: true, getAttribute: () => right, querySelectorAll: () => inputs,
      querySelector: k => ({ '.check': check, '.reveal': reveal })[k],
    })
    box.parentNode = { querySelector: k => ({ '.try-status': status, '.answer': answer })[k] }
    const pick = (...values) => {
      for (const el of inputs) el.checked = values.includes(Number(el.value))
      box.on.change()
    }
    const press = button => { button.on.click(); return status.textContent }
    return { box, answer, status, pick, check: () => press(check), reveal: () => press(reveal), isFocused: () => focused === answer }
  })
  const script = html.match(/<script>(?:(?!<\/script>)[\s\S])*<\/script>\s*<script>([\s\S]*?)<\/script>/)[1]
  // Only a document: a call to fetch or a use of localStorage would throw.
  const forbidden = () => { throw new Error('the practice try must not send or store anything') }
  const context = { document: { querySelectorAll: () => cards.map(c => c.box) }, fetch: forbidden }
  Object.defineProperty(context, 'localStorage', { get: forbidden })
  vm.runInNewContext(script, context)
  return cards
}

const practicePage = () => result({
  id: 'x', title: 't', subject: 's', submitted_at: Date.now(), score: 0, answers: [1, [0]], results: [{ score: 0 }, { score: 0.5 }],
  questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0, points: 1 }, { type: 'multi', q: 'q', options: ['a', 'b', 'c'], correct: [2, 0], points: 1 }],
})
const WRONG = '✗ עוד לא. אפשר לנסות שוב, או להראות את התשובה'

test('the practice script hides the answer until the right one is picked', () => {
  const [card] = runPractice(practicePage())
  assert.deepEqual([card.box.hidden, card.answer.hidden, card.status.textContent], [false, true, ''])
  assert.equal(card.check(), 'קודם בוחרים תשובה')
  card.pick(1)
  assert.equal(card.status.textContent, '')
  assert.equal(card.check(), WRONG)
  assert.equal(card.answer.hidden, true)
  card.pick(0)
  assert.equal(card.status.textContent, '')
  assert.equal(card.check(), '✓ נכון! (בתרגול)')
  assert.deepEqual([card.box.hidden, card.answer.hidden, card.isFocused()], [true, false, true])
})

test('a practice try at several options needs the exact set', () => {
  const [, card] = runPractice(practicePage())
  for (const picks of [[0], [0, 1, 2], [1, 2]]) {
    card.pick(...picks)
    assert.equal(card.check(), WRONG, String(picks))
  }
  card.pick(2, 0)
  assert.equal(card.check(), '✓ נכון! (בתרגול)')
  assert.equal(card.answer.hidden, false)
})

test('the answer can just be shown, and each question stays on its own', () => {
  const [first, second] = runPractice(practicePage())
  first.pick(1)
  first.check()
  assert.equal(second.status.textContent, '')
  assert.equal(second.reveal(), '')
  assert.deepEqual([second.box.hidden, second.answer.hidden, second.isFocused()], [true, false, true])
  assert.deepEqual([first.box.hidden, first.answer.hidden, first.status.textContent], [false, true, WRONG])
})

test('a page with a retake and a missed choice question runs both scripts', async () => {
  const html = result({
    id: 'x', title: 't', subject: 's', submitted_at: Date.now(), score: 0, answers: ['📷', 1],
    results: [{ score: null, unreadable: true }, { score: 0 }],
    questions: [photoQuestion, { type: 'single', q: 'q', options: ['a', 'b'], correct: 0, points: 1 }],
  })
  const { parts, seen } = runPage(html, { answer: () => ({ status: 204 }) })
  await parts.input.on.change()
  assert.equal(seen.reloads, 1)
  const [card] = runPractice(html)
  assert.equal(card.answer.hidden, true)
})

test('opening the result page again changes no score, stats or Telegram message', async () => {
  const realFetch = globalThis.fetch
  const sent = []
  globalThis.fetch = async (url, { body }) => { sent.push(JSON.parse(body).text); return { ok: true } }
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'fake-token', TELEGRAM_CHAT_ID: '1' })
  try {
    const { id } = await tool('create_assignment', { kid: 'noam', title: 't', subject: 's', questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }] })
    const host = 'noam.example.com'
    const cookie = await login(host)
    await call(`/a/${id}`, { method: 'POST', host, headers: { cookie }, body: new URLSearchParams({ q0: '1' }) })
    const state = async () => [await tool('get_assignment', { id }), await tool('get_stats', {}), [...sent]]
    const before = await state()
    assert.equal(before[2].length, 1)
    for (let n = 0; n < 3; n++) assert.ok((await (await call(`/a/${id}`, { host, headers: { cookie } })).text()).includes('class="practice"'))
    assert.deepEqual(await state(), before)
  } finally {
    globalThis.fetch = realFetch
    delete process.env.TELEGRAM_BOT_TOKEN
    delete process.env.TELEGRAM_CHAT_ID
  }
})

test('an explanation is nowhere in a page before the homework is sent', async () => {
  const marker = 'MARKER-7Q'
  const questions = [
    { type: 'single', q: 'q', options: ['a', 'b'], correct: 0 },
    { type: 'multi', q: 'q', options: ['a', 'b'], correct: [0] },
    { type: 'text', q: 'q', answer: 'a' },
    { type: 'photo', q: 'q', answer: 'a' },
  ].map(q => ({ ...q, explanation: marker }))
  const { id } = await tool('create_assignment', { kid: 'noam', title: 't', subject: 's', questions })
  const host = 'noam.example.com'
  const cookie = await login(host)
  const page = async path => (await call(path, { host, headers: { cookie } })).text()
  assert.equal(await upload(`/a/${id}/photo/3`, cookie, JPEG, {}, host), 204)
  for (const path of [`/a/${id}`, '/']) assert.ok(!(await page(path)).includes(marker), path)

  const realFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '[{"i":2,"score":1},{"i":3,"score":1}]' } }] }) })
  process.env.OPENROUTER_API_KEY = 'test'
  try {
    await call(`/a/${id}`, { method: 'POST', host, headers: { cookie }, body: new URLSearchParams({ q0: '1', q2: 'x' }) })
    assert.equal((await page(`/a/${id}`)).split(marker).length - 1, 4)
    assert.ok(!(await page('/')).includes(marker))
  } finally {
    globalThis.fetch = realFetch
    delete process.env.OPENROUTER_API_KEY
  }
})

test('create_assignment asks for an explanation, and get_assignment returns it', async () => {
  const { result } = await (await mcp({ method: 'tools/list' })).json()
  const create = result.tools.find(t => t.name === 'create_assignment')
  assert.match(create.description, /Write a short, age-appropriate explanation for every question\./)
  const item = create.inputSchema.properties.questions.items
  assert.deepEqual([item.properties.explanation.type, item.properties.explanation.maxLength], ['string', 600])
  assert.match(item.properties.explanation.description, /^Write one for every question/)
  assert.ok(!item.required.includes('explanation'))

  const question = { type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }
  const { id } = await tool('create_assignment', { kid: 'noam', title: 't', subject: 's', questions: [{ ...question, explanation: ' because ' }] })
  assert.equal((await tool('get_assignment', { id })).questions[0].explanation, 'because')

  const count = async () => (await (await mcp({ method: 'tools/call', params: { name: 'list_assignments', arguments: { kid: 'noam' } } })).json()).result.content[1].text
  const before = await count()
  const bad = await (await mcp({ method: 'tools/call', params: { name: 'create_assignment', arguments: { kid: 'noam', title: 't', subject: 's', questions: [question, { ...question, explanation: 7 }] } } })).json()
  assert.deepEqual([bad.result.isError, bad.result.content[0].text], [true, 'question 2: explanation must be text'])
  assert.equal(await count(), before)
})

test('a draft made on a reopened page is restored exactly after a reload', () => stubbed(async () => {
  const marker = 'MARKER-EXPLAIN'
  const questions = [
    { type: 'single', q: 'q', options: ['a', 'b'], correct: 0 },
    { type: 'multi', q: 'q', options: ['a', 'b', 'c'], correct: [0] },
    { type: 'text', q: 'q', answer: 'a' },
  ].map(q => ({ ...q, explanation: marker }))
  const id = await homework(questions)
  const cookie = await login(HOST)
  await send(id, cookie, [['q0', '1'], ['q1', '1'], ['q1', '2'], ['q2', 'old text']])
  assert.ok((await view(id, cookie)).includes(marker))
  await tool('reopen_assignment', { id })
  const html = await view(id, cookie)
  // Nothing of the earlier send's practice or explanations.
  assert.ok(!html.includes(marker) && !html.includes('class="practice"'))

  const answers = page => ['q0', 'q1', 'q2'].map(page.values)
  const edit = (page, changes) => {
    for (const f of page.fields) {
      if (f.type === 'textarea') f.value = changes[f.name]
      else f.checked = changes[f.name].includes(f.value)
    }
    page.input()
  }
  for (const changes of [{ q0: ['0'], q1: ['0'], q2: '' }, { q0: [], q1: [], q2: 'new text' }]) {
    const page = runForm(html)
    edit(page, changes)
    const reloaded = runForm(html, { draft: page.seen.stored })
    assert.deepEqual(answers(reloaded), [changes.q0, changes.q1, [changes.q2]])
    // The sent text is still one tap away.
    assert.equal(reloaded.boxes.before2.hidden, false)
  }

  // Unmarked, or saved over an older sent version: a sent choice stays, and empty text does not clear.
  const older = [['q0', '0'], ['q1', '0'], ['q2', '']]
  for (const draft of [older, [...older, ['_sent', '[0,[0],"earlier"]']]]) {
    assert.deepEqual(answers(runForm(html, { draft })), [['1'], ['1', '2'], ['old text']])
  }
}))
