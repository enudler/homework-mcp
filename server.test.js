import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

Object.assign(process.env, { SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: 'dana:Dana,noam:Noam,kim:Kim', BASE_DOMAIN: 'example.com', DB_PATH: ':memory:' })
const { handler } = await import('./server.js')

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
