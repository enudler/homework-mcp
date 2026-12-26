import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dir = mkdtempSync(join(tmpdir(), 'homework-history-'))
const DB_PATH = join(dir, 'test.db')
const KIDS = ['dana', 'noam', 'kim', 'lior', 'omer', 'tal', 'gal', 'roni']
Object.assign(process.env, { SECRET: 's'.repeat(32), MCP_TOKEN: 't'.repeat(32), KIDS: KIDS.map(k => `${k}:${k}`).join(','), BASE_DOMAIN: 'example.com', DB_PATH })
for (const k of ['OPENROUTER_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'CALENDAR_URL']) delete process.env[k]
const { handler } = await import('./server.js')

const server = http.createServer(handler).listen(0)
const db = new DatabaseSync(DB_PATH)
test.after(() => {
  server.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const call = async (name, args) => {
  const res = await fetch(`http://localhost:${server.address().port}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${'t'.repeat(32)}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return (await res.json()).result
}
const history = async args => {
  const { content, isError } = await call('list_assignments', args)
  assert.ok(!isError, content[0].text)
  assert.equal(content.length, 2)
  const [list, { total }] = content.map(c => JSON.parse(c.text))
  return { list, ids: list.map(a => a.id), total }
}
const failure = async args => {
  const { content, isError } = await call('list_assignments', args)
  assert.equal(isError, true)
  assert.equal(content.length, 1)
  return content[0].text
}
// Returns the ids newest first, like the history.
const create = async (kid, n) => {
  const ids = []
  for (let i = 0; i < n; i++) {
    const { content } = await call('create_assignment', { kid, title: `made-up ${i}`, subject: 's', questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }] })
    ids.unshift(JSON.parse(content[0].text).id)
  }
  return ids
}
// A null score leaves the one answer waiting for a grade.
const submit = (id, at, score) => db.prepare('UPDATE assignments SET submitted_at = ?, score = ?, results = ? WHERE id = ?')
  .run(at, score, JSON.stringify([{ score: score === null ? null : score / 100 }]), id)
const kidStats = async kid => JSON.parse((await call('get_stats', {})).content[0].text).kids.find(k => k.kid === kid)
const walk = async (kid, limit) => {
  const pages = []
  let before
  do {
    const { ids } = await history({ kid, limit, before })
    pages.push(ids)
    before = ids.at(-1)
  } while (pages.at(-1).length === limit && pages.length < 50)
  return pages
}

test('the history is the 20 newest and the total', async () => {
  const all = await create('dana', 25)
  const { list, ids, total } = await history({ kid: 'dana' })
  assert.deepEqual(ids, all.slice(0, 20))
  assert.equal(total, 25)
  assert.deepEqual(Object.keys(list[0]), ['id', 'title', 'subject', 'questions', 'url', 'created', 'submitted', 'score', 'waiting', 'reopened'])
  assert.deepEqual(await history({ kid: 'noam' }), { list: [], ids: [], total: 0 })
})

test('paging visits every assignment once, also across a shared millisecond', async t => {
  const older = await create('kim', 4)
  const now = Date.now() + 1000
  const clock = t.mock.method(Date, 'now', () => now)
  const tied = await create('kim', 6)
  clock.mock.restore()
  const all = [...tied, ...older]
  // The first boundary, after 4, falls inside the tie.
  for (const limit of [4, 7]) assert.deepEqual((await walk('kim', limit)).flat(), all)
  const pages = await walk('kim', 5)
  assert.deepEqual(pages.map(p => p.length), [5, 5, 0])
  assert.deepEqual(pages.flat(), all)
})

test('a new assignment does not shift the next page, and a deleted cursor is refused', async () => {
  const all = await create('lior', 5)
  const first = await history({ kid: 'lior', limit: 2 })
  await create('lior', 1)
  const second = await history({ kid: 'lior', limit: 2, before: first.ids[1] })
  assert.deepEqual(second.ids, all.slice(2, 4))
  assert.equal(second.total, 6)
  await call('delete_assignment', { id: first.ids[1] })
  assert.match(await failure({ kid: 'lior', before: first.ids[1] }), /before must be/)
})

test('a wrong limit or before says what is allowed', async () => {
  const all = await create('omer', 21)
  const [other] = await create('tal', 1)
  assert.equal((await history({ kid: 'omer', limit: 1 })).ids.length, 1)
  assert.equal((await history({ kid: 'omer', limit: 100 })).ids.length, 21)
  assert.deepEqual((await history({ kid: 'omer', limit: null, before: null })).ids, all.slice(0, 20))
  for (const limit of [0, 101, -1, 2.5, '20', true]) assert.equal(await failure({ kid: 'omer', limit }), 'limit must be a whole number from 1 to 100')
  for (const before of ['unknown', '', 5, other]) assert.equal(await failure({ kid: 'omer', before }), "before must be the id of one of this kid's assignments")
})

test('stats list the 20 last submitted and count all of them', async () => {
  const stats = () => kidStats('gal')
  const newestFirst = await create('gal', 26)
  const ids = newestFirst.toReversed().slice(1) // oldest first; the oldest stays open
  ids.slice(0, 3).forEach((id, i) => submit(id, 1000 + i, 90))
  assert.equal((await stats()).scores.length, 3)

  // ids[0] is old and answered last; ids[1..4] score 0 and fall outside the 20.
  ids.forEach((id, i) => submit(id, 2000 + i, i < 5 ? 0 : 100))
  submit(ids[0], 9000, 50)
  submit(ids[24], 2024, null)
  const got = await stats()
  assert.equal(got.open, 1)
  assert.equal(got.submitted, 25)
  assert.equal(got.average_score, Math.round((19 * 100 + 50) / 24))
  assert.equal(got.scores.length, 20)
  assert.deepEqual(got.scores[0], { title: 'made-up 1', subject: 's', score: 50, waiting: 0, submitted: new Date(9000).toISOString() })
  assert.equal(got.scores[1].score, null)
  assert.deepEqual(got.scores.map(s => s.submitted), got.scores.map(s => s.submitted).toSorted().toReversed())
})

test('correcting a submitted assignment without results builds them first', async () => {
  const { content } = await call('create_assignment', {
    kid: 'noam', title: 'made-up', subject: 's',
    questions: [{ type: 'single', q: 'q', options: ['a', 'b'], correct: 0 }, { type: 'text', q: 'q', answer: 'a' }, { type: 'text', q: 'q', answer: 'a' }, { type: 'text', q: 'q', answer: 'a' }],
  })
  const { id } = JSON.parse(content[0].text)
  // As after a stop between saving the answers and grading them.
  db.prepare('UPDATE assignments SET submitted_at = ?, answers = ? WHERE id = ?').run(1000, JSON.stringify([0, 'made-up answer', 'made-up answer', '']), id)
  const fixed = JSON.parse((await call('correct_grade', { id, question: 2, score: 0 })).content[0].text)
  assert.deepEqual(fixed, { id, question: 2, original_score: null, score: 0, total: 33, waiting: 1 })
  const got = JSON.parse((await call('get_assignment', { id })).content[0].text)
  assert.deepEqual(got.scores, [1, 0, null, 0])
  assert.equal(got.score, 33)
})

test('an old assignment with waiting answers is counted, outside the average and the 20 scores', async () => {
  const [old, ...newer] = (await create('roni', 22)).toReversed()
  newer.forEach((id, i) => submit(id, 2000 + i, 80))
  // A partial score that would lower the average if it counted.
  submit(old, 1000, 0)
  db.prepare('UPDATE assignments SET results = ? WHERE id = ?').run(JSON.stringify([{ score: null }]), old)

  const first = await history({ kid: 'roni' })
  const rest = await history({ kid: 'roni', before: first.ids.at(-1) })
  assert.equal(first.total, 22)
  assert.ok(first.list.every(a => a.waiting === 0))
  assert.deepEqual(rest.list.map(a => [a.id === old, a.waiting]), [[false, 0], [true, 1]])

  const got = await kidStats('roni')
  assert.equal(got.submitted, 22)
  assert.equal(got.open, 0)
  assert.equal(got.waiting, 1)
  assert.equal(got.average_score, 80)
  assert.equal(got.scores.length, 20)
  assert.ok(got.scores.every(s => s.waiting === 0 && s.score === 80))
})

test('deleting or submitting while a photo is still arriving leaves no orphan and changes nothing', async () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
  const request = (path, headers, body) => new Promise((resolve, reject) => {
    const req = http.request({ port: server.address().port, path, method: 'POST', headers: { host: 'noam.example.com', ...headers } }, res => {
      res.resume().on('end', () => resolve(res))
    })
    req.on('error', reject).end(body)
  })
  const cookie = (await request('/login', {}, 'code=secret-code')).headers['set-cookie'][0].split(';')[0]
  const make = async () => JSON.parse((await call('create_assignment', { kid: 'noam', title: 't', subject: 's', questions: [{ type: 'photo', q: 'q', answer: 'a' }] })).content[0].text).id
  const upload = (id, body = JPEG) => request(`/a/${id}/photo/0`, { cookie, 'content-type': 'image/jpeg' }, body)
  const rows = id => db.prepare('SELECT data FROM photos WHERE id = ?').all(id).map(r => Buffer.from(r.data))
  // Headers now, body later: the first checks pass before the assignment changes.
  const slowUpload = async (id, change) => {
    let req
    const status = new Promise((resolve, reject) => {
      req = http.request({ port: server.address().port, path: `/a/${id}/photo/0`, method: 'POST', headers: { host: 'noam.example.com', cookie, 'content-type': 'image/jpeg', 'content-length': JPEG.length + 1 } }, res => resolve(res.resume().statusCode))
      req.on('error', reject).flushHeaders()
    })
    await new Promise(r => setTimeout(r, 100))
    await change()
    req.end(Buffer.concat([JPEG, Buffer.from([9])]))
    return status
  }

  const deleted = await make()
  assert.equal((await upload(deleted)).statusCode, 204)
  assert.equal(rows(deleted).length, 1)
  await call('delete_assignment', { id: deleted })
  assert.equal(rows(deleted).length, 0)

  const gone = await make()
  assert.equal(await slowUpload(gone, () => call('delete_assignment', { id: gone })), 404)
  assert.equal(rows(gone).length, 0)

  const sent = await make()
  await upload(sent)
  assert.equal(await slowUpload(sent, () => request(`/a/${sent}`, { cookie }, '')), 409)
  assert.deepEqual(rows(sent), [JPEG])
})

test('correcting a photo answer before any results exist builds them first', async () => {
  const { content } = await call('create_assignment', {
    kid: 'noam', title: 'made-up', subject: 's',
    questions: [{ type: 'photo', q: 'q', answer: 'a' }, { type: 'photo', q: 'q', answer: 'a' }, { type: 'photo', q: 'q', answer: 'a' }],
  })
  const { id } = JSON.parse(content[0].text)
  db.prepare('UPDATE assignments SET submitted_at = ?, answers = ? WHERE id = ?').run(1000, JSON.stringify(['📷 תמונה', '📷 תמונה', '']), id)
  const fixed = JSON.parse((await call('correct_grade', { id, question: 1, score: 1 })).content[0].text)
  assert.deepEqual(fixed, { id, question: 1, original_score: null, score: 1, total: 50, waiting: 1 })
  const got = JSON.parse((await call('get_assignment', { id })).content[0].text)
  assert.deepEqual([got.scores, got.unreadable], [[1, null, 0], []])
})
