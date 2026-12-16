import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'

Object.assign(process.env, { SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: 'dana:Dana,noam:Noam', BASE_DOMAIN: 'example.com', DB_PATH: ':memory:' })
const { handler } = await import('./server.js')

const server = http.createServer(handler).listen(0)
test.after(() => server.close())
const call = (path, { host = 'homework:3000', ...init } = {}) =>
  fetch(`http://127.0.0.1:${server.address().port}${path}`, { redirect: 'manual', ...init, headers: { 'x-forwarded-host': host, ...init.headers } })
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
