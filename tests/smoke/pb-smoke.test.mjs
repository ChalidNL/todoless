// GH#98 — PocketBase integration smoke suite.
//
// Runs against a REAL PocketBase booted with the repo's pb_hooks + pb_migrations
// (see scripts/pb-smoke.sh). Uses node:test + global fetch — no browser.
//
// Sequence per GH#98: setup-status → first admin onboarding → invite → second
// user → shared vs private visibility → block/unblock → complete a recurring
// task → ICS export → password change → companion register → OpenAPI paths vs
// registered routes.
//
// GH#65 OpenAPI parity gate (active, not todo):
//   - every documented path (from /api/openapi.json) must be registered by a
//     routerAdd() in pb_hooks/*.pb.js or by PocketBase-native collection CRUD
//   - every hook-registered route must be documented (vice versa)
//   - every documented path must answer on the live server with its documented
//     method (probe; 404 = missing route)
//
// Env: PB_URL (default http://127.0.0.1:8090)
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const BASE = process.env.PB_URL || 'http://127.0.0.1:8090'

async function api(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { data = text }
  return { status: res.status, data }
}

async function auth(identity, password) {
  const r = await api('POST', '/api/collections/users/auth-with-password', { body: { identity, password } })
  return { token: r.data?.token, record: r.data?.record }
}

// --- 0. Server sanity ------------------------------------------------
// PB_VERSION is exported by scripts/pb-smoke.sh (default '0.40.4'); the
// endpoint reports the real runtime version, so the expectation must come
// from the launched binary, not a hard-coded literal (GH#33).
const EXPECTED_PB = process.env.PB_VERSION || '0.40.4'

test('pb is reachable: health, version, hook-health', async () => {
  const health = await api('GET', '/api/health')
  assert.equal(health.status, 200)

  const version = await api('GET', '/api/version')
  assert.equal(version.status, 200)
  assert.equal(version.data?.pb, EXPECTED_PB)
  // branch/commit are no longer hard-coded (GH#33): they mirror the env the
  // binary was booted with (build-time baked, or exported by the caller).
  // CI boots clean, so they fall back to 'unknown' instead of pretending to
  // be main/a SHA.
  assert.equal(version.data?.branch, process.env.TODOLESS_BRANCH || 'unknown')
  assert.equal(version.data?.commit, process.env.COMMIT_SHA || 'unknown')

  const hook = await api('GET', '/api/hook-health')
  assert.equal(hook.status, 200)
  assert.equal(hook.data?.ok, true)
})

// --- 0b. GH#56: request-logger must see real status codes -------------
test('request logger records 4xx statuses (unauthenticated + bad input)', async () => {
  // Custom-route 401 — the request-logger middleware must emit a warn line
  // (verified by scripts/pb-smoke.sh against serve.log afterwards).
  const noAuth = await api('POST', '/api/invites/create', { body: { type: 'human' } })
  assert.equal(noAuth.status, 401)

  // Custom-route 400 — also a warn line, and the response body must be intact.
  // (GH#26 removed the debug record-creating endpoint; validate-invite
  // without a code is the auth-free custom-route 400 used instead.)
  const badInput = await api('GET', '/api/validate-invite')
  assert.equal(badInput.status, 400)
  assert.equal(badInput.data?.message, 'code required')
})

// --- 0b. GH#43: the stdout request log shows the client IP behind a proxy ----
// z069 configures trustedProxy (X-Forwarded-For, rightmost). The request
// logger must resolve the IP the same way PocketBase does (e.realIP()), not
// log the proxy's remoteAddr. scripts/pb-smoke.sh asserts the resulting
// serve.log line (ip=203.0.113.9 for this request).
test('request logger resolves the client IP from X-Forwarded-For (GH#43)', async () => {
  const res = await fetch(BASE + '/api/validate-invite', { headers: { 'X-Forwarded-For': '203.0.113.9' } })
  assert.equal(res.status, 400) // "code required" — any logged status is fine
})

// --- 0c. GH#36: direct user creation stays closed after all migrations ------
// users.createRule must be null (locked) when the full migration chain has
// applied: an anonymous POST to the native users API must be forbidden. If a
// migration or its down()-rollback restores '' (public), this returns 4xx
// validation instead of 403 and the guard fails.
test('anonymous direct create on users collection is forbidden (createRule = null) [GH#36]', async () => {
  const r = await api('POST', '/api/collections/users/records', {
    body: {
      email: 'intruder@smoke.test', password: 'password123', passwordConfirm: 'password123',
      name: 'Intruder', family_name: 'Nope', user_type: 'family_member', language: 'en',
    },
  })
  assert.equal(r.status, 403, 'direct user creation must be blocked (createRule = null)')
})

// --- 1. setup-status (fresh boot has no users) -----------------------
test('setup-status reports a fresh instance', async () => {
  const r = await api('GET', '/api/setup-status')
  assert.equal(r.status, 200)
  assert.equal(r.data?.has_users, false)
  assert.equal(r.data?.setup_complete, false)
})

// --- 1b. GH#15 — bootstrapping with user_type agent must be rejected ---
// so a fresh install can never end up with an admin-less family. Runs
// before the real bootstrap below, while the DB still has zero users.
test('bootstrap rejects user_type agent (GH#15)', async () => {
  const r = await api('POST', '/api/register', {
    body: {
      email: 'agent-bootstrap@smoke.test', password: 'password123', passwordConfirm: 'password123',
      name: 'Agent Bootstrap', family_name: 'Smoke Family', user_type: 'agent', language: 'en',
    },
  })
  assert.equal(r.status, 400)
  assert.ok(r.data?.error, 'expected an error message')

  const r2 = await api('POST', '/api/register', {
    body: {
      email: 'assistant-bootstrap@smoke.test', password: 'password123', passwordConfirm: 'password123',
      name: 'Assistant Bootstrap', family_name: 'Smoke Family', user_type: 'family_assistant', language: 'en',
    },
  })
  assert.equal(r2.status, 400, 'legacy family_assistant alias must be rejected too')

  const status = await api('GET', '/api/setup-status')
  assert.equal(status.data?.has_users, false, 'rejected bootstrap attempts must not create a user')
})

// --- 2. First admin onboarding ---------------------------------------
let admin = null
let adminToken = null

test('first admin registers via /api/register (bootstrap)', async () => {
  const r = await api('POST', '/api/register', {
    body: {
      email: 'admin@smoke.test', password: 'password123', passwordConfirm: 'password123',
      name: 'Smoke Admin', family_name: 'Smoke Family', user_type: 'family_member', language: 'en',
    },
  })
  assert.equal(r.status, 201)
  assert.ok(r.data?.user?.id, 'expected user id')
  assert.equal(r.data?.user?.role, 'admin')
  assert.ok(r.data?.user?.family_id, 'expected family_id')
  admin = r.data.user
})

test('admin can authenticate', async () => {
  const a = await auth('admin@smoke.test', 'password123')
  assert.ok(a.token, 'expected token')
  adminToken = a.token
})

// --- GH#9: unexpected exceptions go through lib/errors.js -------------------
// A malformed JSON body makes c.requestInfo() throw inside the handler. The
// catch block must answer with the generic respondError() body (500, no
// exception text) — not PocketBase's fallback "Something went wrong" 400,
// which is what clients got while respondError was only bound on the loader
// VM's globalThis and threw ReferenceError in every executor VM.
// scripts/pb-smoke.sh additionally asserts that the real error reached
// serve.log via a [respondError] line and that no "is not defined" occurred.
test('a handler exception yields the generic respondError body, not a PB fallback (GH#9)', async () => {
  const res = await fetch(BASE + '/api/invites/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: '{"type": ',
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { data = text }
  assert.equal(res.status, 500, text)
  assert.deepEqual(data, { error: 'Internal server error' })
})

// --- 3. Invite --------------------------------------------------------
let inviteCode = null

test('admin creates an invite (12-char code)', async () => {
  const r = await api('POST', '/api/invites/create', { token: adminToken, body: { type: 'human' } })
  assert.equal(r.status, 201)
  assert.equal(r.data?.code?.length, 12)
  inviteCode = r.data.code
})

test('invite validates publicly (POST body; GET kept for old clients)', async () => {
  const r = await api('POST', '/api/validate-invite', { body: { code: inviteCode.toLowerCase() } })
  assert.equal(r.status, 200)
  assert.equal(r.data?.valid, true)
  assert.equal(r.data?.code, inviteCode)
  // #235: the public answer does not reveal the household or the inviter.
  for (const key of ['family_id', 'family_name', 'invited_by']) {
    assert.equal(r.data?.[key], undefined, `${key} must not be in the public answer`)
  }
  const legacy = await api('GET', `/api/validate-invite?code=${encodeURIComponent(inviteCode)}`)
  assert.equal(legacy.status, 200)
  assert.equal(legacy.data?.valid, true)
  const missing = await api('POST', '/api/validate-invite', { body: {} })
  assert.equal(missing.status, 400)
  const unknown = await api('POST', '/api/validate-invite', { body: { code: 'NOSUCHCODE99' } })
  assert.equal(unknown.data?.valid, false)
})

// --- 4. Second user ---------------------------------------------------
let member = null
let memberToken = null

test('second user registers with the invite code', async () => {
  const r = await api('POST', '/api/register', {
    body: {
      email: 'member@smoke.test', password: 'password123', passwordConfirm: 'password123',
      name: 'Smoke Member', firstName: 'Smoke', lastName: 'Member', invite_code: inviteCode, user_type: 'family_member', language: 'en',
    },
  })
  assert.equal(r.status, 201)
  assert.ok(r.data?.user?.id, 'expected user id')
  assert.equal(r.data?.user?.role, 'member')
  assert.equal(r.data?.user?.family_id, admin.family_id, 'member joins the same family')
  member = r.data.user
})

test('member can authenticate', async () => {
  const a = await auth('member@smoke.test', 'password123')
  assert.ok(a.token, 'expected token')
  // Structured name from the register form is persisted (profile edits it).
  assert.equal(a.record?.first_name, 'Smoke')
  assert.equal(a.record?.last_name, 'Member')
  memberToken = a.token
})

// --- 4b. Ownership guard (pb_hooks/18_ownership_guard.pb.js) ---------------
// A signed-in member must not be able to mint credentials or plant records in
// someone else's name through the native collection API. Before the guard a
// member could create an api_token with a self-chosen secret bound to the
// admin (full API access as the admin), an agent key, or an invite bound to
// another user's family.
test('member cannot forge api tokens, agent keys, invites or families via the native API', async () => {
  const forged = [
    ['api_tokens', { name: 'x', token_hash: 'a'.repeat(64), permissions: ['*'], enabled: true, user: admin.id }],
    ['agent_keys', { name: 'x', key_hash: 'b'.repeat(64), key_prefix: 'tlsk_forged', scopes: ['*'], active: true, user: admin.id }],
    ['invite_codes', { code: 'FORGEDCODE01', expires_at: '2099-01-01 00:00:00Z', used: false, user: admin.id, type: 'human' }],
    ['families', { name: 'Forged family' }],
  ]
  for (const [collection, body] of forged) {
    const r = await api('POST', `/api/collections/${collection}/records`, { token: memberToken, body })
    assert.equal(r.status, 403, `${collection}: native create must be forbidden`)
  }
  const invite = await api('GET', '/api/validate-invite?code=FORGEDCODE01')
  assert.notEqual(invite.data?.valid, true, 'forged invite must not exist')
})

test('member cannot create or re-own records in another user\'s name', async () => {
  const spoof = await api('POST', '/api/collections/items/records', { token: memberToken, body: { title: 'Spoofed', user: admin.id } })
  assert.equal(spoof.status, 403)

  const own = await api('POST', '/api/collections/items/records', { token: memberToken, body: { title: 'Owner defaulted' } })
  assert.equal(own.status, 200)
  assert.equal(own.data?.user, member.id, 'omitted owner defaults to the caller')

  const repoint = await api('PATCH', `/api/collections/items/records/${own.data.id}`, { token: memberToken, body: { user: admin.id } })
  assert.equal(repoint.status, 403, 'owner field is immutable via the native API')

  const edit = await api('PATCH', `/api/collections/items/records/${own.data.id}`, { token: memberToken, body: { title: 'Edited', user: member.id } })
  assert.equal(edit.status, 200, 'normal edits (unchanged owner) keep working')
  assert.equal(edit.data?.title, 'Edited')
})

test('member cannot change their own member_type', async () => {
  const r = await api('PATCH', `/api/collections/users/records/${member.id}`, { token: memberToken, body: { member_type: 'agent' } })
  assert.equal(r.status, 400)
})

test('families and agent audit log are not readable across tenants', async () => {
  const families = await api('GET', '/api/collections/families/records?perPage=200', { token: memberToken })
  assert.equal(families.status, 200)
  assert.deepEqual((families.data?.items || []).map((f) => f.id), [admin.family_id])

  const audit = await api('GET', '/api/collections/agent_audit_log/records?perPage=200', { token: memberToken })
  assert.equal(audit.status, 200)
  assert.ok((audit.data?.items || []).every((row) => row.user === member.id), 'only own audit rows are visible')
})

// --- 5. Shared vs private visibility ----------------------------------
test('member sees shared but not private tasks (v1 list + native API)', async () => {
  // Admin creates one shared and one private task via the native records API
  // (the /api/v1 create action does not carry is_private).
  const shared = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke shared task', is_private: false, status: 'todo', user: admin.id },
  })
  assert.equal(shared.status, 200)

  const priv = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke private task', is_private: true, status: 'todo', user: admin.id },
  })
  assert.equal(priv.status, 200)
  assert.equal(priv.data?.is_private, true)

  const v1 = await api('POST', '/api/v1', { token: memberToken, body: { action: 'list' } })
  assert.equal(v1.status, 200)
  const v1Titles = (v1.data?.items || (Array.isArray(v1.data) ? v1.data : [])).map((i) => i.title)
  assert.ok(v1Titles.includes('Smoke shared task'), 'shared task should be visible')
  assert.ok(!v1Titles.includes('Smoke private task'), 'private task must be hidden')

  const native = await api('GET', '/api/collections/tasks/records?perPage=100', { token: memberToken })
  assert.equal(native.status, 200)
  const nativeTitles = (native.data?.items || []).map((i) => i.title)
  assert.ok(nativeTitles.includes('Smoke shared task'), 'shared task should be visible natively')
  assert.ok(!nativeTitles.includes('Smoke private task'), 'private task must be hidden natively')
})

// --- 5c. #77: realtime update events are broadcast ----------------------------
// A record hook that did not call e.next() (17_recurring) silently suppressed
// every realtime "update" event, so other devices never saw edits live.
test('realtime delivers create, update and delete events to family members', async () => {
  const res = await fetch(BASE + '/api/realtime')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  let clientId = null
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value)
      let idx
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const chunk = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        const event = /event:(.*)/.exec(chunk)?.[1]?.trim()
        const data = /data:(.*)/.exec(chunk)?.[1]
        if (event === 'PB_CONNECT') clientId = JSON.parse(data).clientId
        else if (event) events.push(JSON.parse(data).action)
      }
    }
  })()
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  for (let i = 0; i < 50 && !clientId; i++) await wait(50)
  assert.ok(clientId, 'realtime connection established')
  const sub = await fetch(BASE + '/api/realtime', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ clientId, subscriptions: ['tasks/*'] }),
  })
  assert.equal(sub.status, 204)

  const created = await api('POST', '/api/collections/tasks/records', { token: memberToken, body: { title: 'Realtime probe', status: 'todo', user: member.id } })
  assert.equal(created.status, 200)
  await wait(300)
  const updated = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: memberToken, body: { title: 'Realtime probe 2' } })
  assert.equal(updated.status, 200)
  await wait(300)
  await api('DELETE', `/api/collections/tasks/records/${created.data.id}`, { token: memberToken })
  for (let i = 0; i < 40 && events.length < 3; i++) await wait(50)
  await reader.cancel()
  await pump.catch(() => {})
  assert.deepEqual(events, ['create', 'update', 'delete'])
})

// --- 5d. #100: subscribable calendar feed --------------------------------------
test('calendar feed: text/calendar with a calendar-only URL token, ETag/304, privacy kept', async () => {
  const dated = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke feed event', status: 'todo', is_private: false, user: admin.id, due_date: '2026-11-05 09:00:00.000Z' },
  })
  assert.equal(dated.status, 200)
  const hidden = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke feed private', status: 'todo', is_private: true, user: admin.id, due_date: '2026-11-05 10:00:00.000Z' },
  })
  assert.equal(hidden.status, 200)

  const mint = async (permissions) => (await api('POST', '/api/api-tokens', { token: memberToken, body: { name: 'feed', permissions } })).data.token
  const calendarToken = await mint(['calendar:read'])
  const wideToken = await mint(['calendar:read', 'tasks:write'])

  const res = await fetch(`${BASE}/api/calendar.ics?token=${encodeURIComponent(calendarToken)}`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /^text\/calendar/)
  const body = await res.text()
  assert.match(body, /^BEGIN:VCALENDAR\r\n/)
  assert.match(body, /SUMMARY:Smoke feed event/)
  assert.doesNotMatch(body, /Smoke feed private/, "another member's private task never appears")
  const etag = res.headers.get('etag')
  assert.ok(etag)

  const again = await fetch(`${BASE}/api/calendar.ics?token=${encodeURIComponent(calendarToken)}`, { headers: { 'If-None-Match': etag } })
  assert.equal(again.status, 304)

  assert.equal((await fetch(`${BASE}/api/calendar.ics?token=${encodeURIComponent(wideToken)}`)).status, 403, 'URL tokens must be calendar-only')
  assert.equal((await fetch(`${BASE}/api/calendar.ics?token=tl_invalid`)).status, 401)
  assert.equal((await fetch(`${BASE}/api/calendar.ics`)).status, 401)
})

// --- 5a. GH#28/#102: paginated, family-scoped entry listing ------------------
test('entries and v1 list paginate on request and keep privacy', async () => {
  const legacy = await api('GET', '/api/entries', { token: memberToken })
  assert.equal(legacy.status, 200)
  assert.ok(Array.isArray(legacy.data), 'no page/perPage -> legacy array')
  const visible = legacy.data.length
  assert.ok(visible >= 1)
  assert.ok(!legacy.data.some((e) => e.title === 'Smoke private task'), 'private task never listed')

  const seen = []
  for (let page = 1; page <= visible; page++) {
    const r = await api('GET', `/api/entries?page=${page}&perPage=1`, { token: memberToken })
    assert.equal(r.status, 200)
    assert.equal(r.data.totalItems, visible)
    assert.equal(r.data.totalPages, visible)
    seen.push(...r.data.items.map((e) => e.id))
  }
  assert.deepEqual(seen.sort(), legacy.data.map((e) => e.id).sort())

  const v1 = await api('POST', '/api/v1', { token: memberToken, body: { action: 'list', page: 1, perPage: 500 } })
  assert.equal(v1.status, 200)
  assert.equal(v1.data.totalItems, visible)

  const bad = await api('GET', '/api/entries?perPage=5000', { token: memberToken })
  assert.equal(bad.status, 400)
})

// --- 5b. GH#75: single-call boot payload --------------------------------
// GET /api/bootstrap must return exactly the 9 UI collections in one
// family-scoped call, apply the same privacy rules as the SDK listRules
// (tasks privacy + label visibility), and omit the collections the UI never
// renders at boot (sprints/rewards/goals/projects).
// GH#17 covered the task routes; the grocery routes kept accepting any
// assignee/shop id (stored dangling), and POST /api/tasks paired subtask ids
// with the wrong titles when an entry had an empty title.
test('grocery routes validate assignee and shop; /api/tasks reports the subtasks it created', async () => {
  const unknownUser = 'nosuchuser00000'
  const badAssignee = await api('POST', '/api/groceries', { token: adminToken, body: { title: 'Smoke grocery', assigned_to: unknownUser } })
  assert.equal(badAssignee.status, 400, JSON.stringify(badAssignee.data))
  const badShop = await api('POST', '/api/groceries', { token: adminToken, body: { title: 'Smoke grocery', shop_id: 'nosuchshop00000' } })
  assert.equal(badShop.status, 400, JSON.stringify(badShop.data))

  const shop = await api('POST', '/api/collections/shops/records', { token: adminToken, body: { name: 'Smoke shop', color: '#123456', user: admin.id } })
  assert.equal(shop.status, 200, JSON.stringify(shop.data))
  const ok = await api('POST', '/api/groceries', { token: adminToken, body: { title: 'Smoke grocery', assigned_to: member.id, shop_id: shop.data.id } })
  assert.equal(ok.status, 201, JSON.stringify(ok.data))
  const patchBad = await api('PATCH', `/api/groceries/${ok.data.id}`, { token: adminToken, body: { assigned_to: unknownUser } })
  assert.equal(patchBad.status, 400)
  const patchOk = await api('PATCH', `/api/groceries/${ok.data.id}`, { token: adminToken, body: { assigned_to: '', shop_id: '' } })
  assert.equal(patchOk.status, 200)

  const withSubtasks = await api('POST', '/api/tasks', {
    token: adminToken,
    body: { title: 'Smoke parent with subtasks', subtasks: [{ title: '' }, { title: 'Second' }, { title: 'Third' }] },
  })
  assert.equal(withSubtasks.status, 201, JSON.stringify(withSubtasks.data))
  assert.deepEqual(withSubtasks.data.subtasks.map((st) => st.title), ['Second', 'Third'])
  assert.deepEqual(withSubtasks.data.subtasks.map((st) => st.id), withSubtasks.data.subtaskIds)

  const tokUnknown = await api('GET', `/api/members/${unknownUser}/token`, { token: adminToken })
  assert.equal(tokUnknown.status, 404)
})

test('bootstrap loads all UI collections in one family-scoped call', async () => {
  const noAuth = await api('GET', '/api/bootstrap')
  assert.equal(noAuth.status, 401, 'unauthenticated bootstrap must be rejected')

  const r = await api('GET', '/api/bootstrap', { token: memberToken })
  assert.equal(r.status, 200)
  assert.ok(r.data && typeof r.data === 'object', 'expected a JSON object payload')

  // Exactly the 9 boot collections, raw records (arrays) except settings.
  const expectedKeys = ['tasks', 'items', 'notes', 'labels', 'shops', 'users', 'invites', 'reminders', 'settings']
  for (const key of expectedKeys) {
    assert.ok(Object.prototype.hasOwnProperty.call(r.data, key), `missing boot key: ${key}`)
  }
  assert.ok(Array.isArray(r.data.tasks), 'tasks must be an array of raw records')
  assert.ok(Array.isArray(r.data.items), 'items must be an array of raw records')
  assert.ok(Array.isArray(r.data.notes), 'notes must be an array of raw records')
  assert.ok(Array.isArray(r.data.labels), 'labels must be an array of raw records')
  assert.ok(Array.isArray(r.data.shops), 'shops must be an array of raw records')
  assert.ok(Array.isArray(r.data.users), 'users must be an array of raw records')
  assert.ok(Array.isArray(r.data.invites), 'invites must be an array of raw records')
  assert.ok(Array.isArray(r.data.reminders), 'reminders must be an array of raw records')
  assert.ok(r.data.settings === null || typeof r.data.settings === 'object', 'settings must be a raw record or null')
  assert.equal(Object.keys(r.data).length, 9, 'bootstrap must return exactly the 9 UI collections')

  // Collections the UI never renders at boot must be absent.
  for (const absent of ['sprints', 'rewards', 'goals', 'projects', 'calendar_events', 'briefings', 'entries']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(r.data, absent), `bootstrap must NOT include ${absent}`)
  }

  // Privacy is enforced server-side (findRecordsByFilter bypasses listRules):
  // the member (same family as admin) sees the shared task but not admin's
  // private task; raw records carry the snake_case fields the normalizers read.
  const taskTitles = (r.data.tasks || []).map((rec) => rec.title)
  assert.ok(taskTitles.includes('Smoke shared task'), 'family-visible task must be in bootstrap')
  assert.ok(!taskTitles.includes('Smoke private task'), 'private task must be filtered out of bootstrap')

  // Auth users must be family-scoped: caller + family members, raw records.
  const userIds = (r.data.users || []).map((rec) => rec.id)
  assert.ok(userIds.includes(member.id), 'caller must be in bootstrap users')
  assert.ok(userIds.includes(admin.id), 'same-family member must be in bootstrap users')
})

// --- 6. Block/unblock --------------------------------------------------
test('admin blocks the member', async () => {
  const r = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'set_user_block', user_id: member.id, blocked: true },
  })
  assert.equal(r.status, 200)
  assert.equal(r.data?.blocked, true)
})

test('blocked member is rejected on read paths', async () => {
  // member_status=blocked must be enforced on every read path: the unified
  // /api/v1 list action, PB native /api/collections/* reads, and /api/entries.
  // Blocked keeps a valid auth token; all three paths must refuse it (403).
  const v1 = await api('POST', '/api/v1', { token: memberToken, body: { action: 'list' } })
  assert.equal(v1.status, 403)
  const v1Data = v1.data || {}
  assert.equal(v1Data.error, 'Account is blocked', 'v1 list should name the block reason')

  const nativeTasks = await api('GET', '/api/collections/tasks/records?perPage=100', { token: memberToken })
  assert.equal(nativeTasks.status, 403)

  const nativeItems = await api('GET', '/api/collections/items/records?perPage=100', { token: memberToken })
  assert.equal(nativeItems.status, 403)

  const entries = await api('GET', '/api/entries', { token: memberToken })
  assert.equal(entries.status, 403)
  assert.equal((entries.data || {}).error, 'Account is blocked', '/api/entries should name the block reason')
})

test('admin unblocks the member', async () => {
  const r = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'set_user_block', user_id: member.id, blocked: false },
  })
  assert.equal(r.status, 200)
  assert.equal(r.data?.blocked, false)
})

test('unblocked member regains access', async () => {
  const v1 = await api('POST', '/api/v1', { token: memberToken, body: { action: 'list' } })
  assert.equal(v1.status, 200)

  const native = await api('GET', '/api/collections/tasks/records?perPage=100', { token: memberToken })
  assert.equal(native.status, 200)

  const entries = await api('GET', '/api/entries', { token: memberToken })
  assert.equal(entries.status, 200)
})

// --- 6b. GH#27 member deletion retention -------------------------------
async function registerDisposableMember(email, name) {
  const invite = await api('POST', '/api/invites/create', { token: adminToken, body: { type: 'human' } })
  assert.equal(invite.status, 201)
  const registered = await api('POST', '/api/register', {
    body: { email, password: 'password123', passwordConfirm: 'password123', name, invite_code: invite.data.code, user_type: 'family_member', language: 'en' },
  })
  assert.equal(registered.status, 201)
  const login = await auth(email, 'password123')
  assert.ok(login.token, 'expected disposable member token')
  return { user: registered.data.user, token: login.token }
}

async function getRecord(collection, id, token = adminToken) {
  return api('GET', `/api/collections/${collection}/records/${id}`, { token })
}

test('deleting a member preserves family-visible records and blocks native user delete (GH#27)', async () => {
  const disposable = await registerDisposableMember('delete-target@smoke.test', 'Delete Target')
  const target = disposable.user
  const targetToken = disposable.token

  const label = await api('POST', '/api/collections/labels/records', {
    token: targetToken,
    body: { name: 'Delete Target Label', color: '#ff00aa', is_private: false, visibility: 'family', owner: target.id, family: admin.family_id, user: target.id, shared_with: [admin.id] },
  })
  assert.equal(label.status, 200)

  const task = await api('POST', '/api/collections/tasks/records', {
    token: targetToken,
    body: { title: 'Delete Target Task', is_private: false, status: 'todo', user: target.id, assigned_to: target.id, completed_by: target.id, label: [label.data.id] },
  })
  assert.equal(task.status, 200)

  const item = await api('POST', '/api/collections/items/records', {
    token: targetToken,
    body: { title: 'Delete Target Grocery', completed: false, user: target.id, assigned_to: target.id },
  })
  assert.equal(item.status, 200)

  const note = await api('POST', '/api/collections/notes/records', {
    token: targetToken,
    body: { title: 'Delete Target Note', content: 'must survive member deletion', is_private: false, user: target.id, assigned_to: target.id },
  })
  assert.equal(note.status, 200)

  const shop = await api('POST', '/api/collections/shops/records', {
    token: targetToken,
    body: { name: 'Delete Target Shop', color: '#00aaff', user: target.id },
  })
  assert.equal(shop.status, 200)

  const privateTask = await api('POST', '/api/collections/tasks/records', {
    token: targetToken,
    body: { title: 'Delete Target Private Task', is_private: true, status: 'todo', user: target.id },
  })
  assert.equal(privateTask.status, 200)

  const nativeDelete = await api('DELETE', `/api/collections/users/records/${target.id}`, { token: adminToken })
  assert.notEqual(nativeDelete.status, 204, 'native users delete must be blocked')
  assert.ok(nativeDelete.status >= 400, `expected native delete rejection, got ${nativeDelete.status}`)
  const stillThere = await getRecord('users', target.id)
  assert.equal(stillThere.status, 200)

  const deleted = await api('POST', '/api/v1', { token: adminToken, body: { action: 'delete_user', user_id: target.id } })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.data?.deleted, true)
  assert.equal(deleted.data?.counts?.transferred?.tasks, 1)
  assert.equal(deleted.data?.counts?.transferred?.items, 1)
  assert.equal(deleted.data?.counts?.transferred?.notes, 1)
  assert.equal(deleted.data?.counts?.transferred?.labels, 1)
  assert.equal(deleted.data?.counts?.transferred?.shops, 1)
  assert.equal(deleted.data?.counts?.cascaded_private?.tasks, 1, 'private task must be counted as cascaded, not transferred')
  assert.equal(deleted.data?.counts?.cleared?.['tasks.assigned_to'], 1)
  assert.equal(deleted.data?.counts?.cleared?.['tasks.completed_by'], 1)
  assert.equal(deleted.data?.counts?.cleared?.['items.assigned_to'], 1)
  assert.equal(deleted.data?.counts?.cleared?.['notes.assigned_to'], 1)

  const gone = await getRecord('users', target.id)
  assert.equal(gone.status, 404)

  const privateTaskAfter = await getRecord('tasks', privateTask.data.id)
  assert.equal(privateTaskAfter.status, 404, 'private task must not survive under the admin')

  const taskAfter = await getRecord('tasks', task.data.id)
  assert.equal(taskAfter.status, 200)
  assert.equal(taskAfter.data?.user, admin.id)
  assert.ok(!taskAfter.data?.assigned_to, 'task assigned_to should be cleared')
  assert.ok(!taskAfter.data?.completed_by, 'task completed_by should be cleared')

  const itemAfter = await getRecord('items', item.data.id)
  assert.equal(itemAfter.status, 200)
  assert.equal(itemAfter.data?.user, admin.id)
  assert.ok(!itemAfter.data?.assigned_to, 'item assigned_to should be cleared')

  const noteAfter = await getRecord('notes', note.data.id)
  assert.equal(noteAfter.status, 200)
  assert.equal(noteAfter.data?.user, admin.id)
  assert.ok(!noteAfter.data?.assigned_to, 'note assigned_to should be cleared')

  const labelAfter = await getRecord('labels', label.data.id)
  assert.equal(labelAfter.status, 200)
  assert.equal(labelAfter.data?.user, admin.id)
  assert.equal(labelAfter.data?.owner, admin.id)
  assert.ok(!(labelAfter.data?.shared_with || []).includes(target.id), 'label shared_with should drop deleted member')

  const shopAfter = await getRecord('shops', shop.data.id)
  assert.equal(shopAfter.status, 200)
  assert.equal(shopAfter.data?.user, admin.id)
})

// --- 7. Complete a recurring task -------------------------------------
// GH#7 (t_gh3654983b): completing a task with repeat_interval must create the
// next occurrence immediately via pb_hooks/17_recurring.pb.js (onRecordAfter-
// UpdateSuccess). The legacy hourly cron was never loaded, so before the fix
// NO next occurrence was ever created.
async function recurringOccurrences(title) {
  const r = await api('GET', '/api/collections/tasks/records?perPage=200', { token: adminToken })
  assert.equal(r.status, 200)
  return (r.data?.items || []).filter((t) => t.title === title)
}

test('recurring task can be created and completed (api/v1 complete)', async () => {
  const rec = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke recurring task', repeat_interval: 'day', status: 'todo', user: admin.id },
  })
  assert.equal(rec.status, 200)
  assert.equal(rec.data?.repeat_interval, 'day')

  const done = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'complete', type: 'task', id: rec.data?.id },
  })
  assert.equal(done.status, 200)
  assert.equal(done.data?.completed, true)

  const after = await api('GET', `/api/collections/tasks/records/${rec.data?.id}`, { token: adminToken })
  assert.equal(after.data?.status, 'done')
  assert.equal(after.data?.repeat_interval, 'day', 'repeat_interval must survive completion')
})

test('completing a recurring task creates exactly one next occurrence (GH#7)', async () => {
  const before = await recurringOccurrences('Smoke recurring task')
  const doneOnes = before.filter((t) => t.status === 'done')
  assert.equal(doneOnes.length, 1, 'expected the single completed recurring task')

  // The completed 'Smoke recurring task' (daily, no due date) must have left a
  // follow-up: the same title, status todo, repeat_interval preserved, and a
  // due_date one day after its completed_at.
  const next = before.filter((t) => t.status !== 'done')
  assert.equal(
    next.length,
    1,
    `expected exactly one next occurrence, got ${next.length}: ${JSON.stringify(before.map((t) => ({ id: t.id, status: t.status, due_date: t.due_date })))}`,
  )
  assert.equal(next[0].repeat_interval, 'day', 'next occurrence must keep the repeat interval')
  const doneAt = new Date(doneOnes[0].completed_at || doneOnes[0].updated).getTime()
  const nextAt = new Date(next[0].due_date).getTime()
  const expectedNextAt = doneAt + 24 * 60 * 60 * 1000
  assert.ok(
    Math.abs(nextAt - expectedNextAt) < 1000,
    `next occurrence must be due about one day after completion (expected ${new Date(expectedNextAt).toISOString()}, got ${new Date(nextAt).toISOString()})`,
  )
})

test('editing a done recurring task does not create a duplicate occurrence (GH#7)', async () => {
  const before = await recurringOccurrences('Smoke recurring task')
  const doneOne = before.find((t) => t.status === 'done')
  assert.ok(doneOne, 'expected the completed recurring task to still exist')

  // Touch the done task (comment edit) — the after-update hook must NOT treat
  // this as a new completion (original().status is already 'done').
  const touch = await api('PATCH', `/api/collections/tasks/records/${doneOne.id}`, {
    token: adminToken,
    body: { blocked_comment: 'edited while done' },
  })
  assert.equal(touch.status, 200)

  const after = await recurringOccurrences('Smoke recurring task')
  const open = after.filter((t) => t.status !== 'done')
  assert.equal(
    open.length,
    1,
    `editing a done recurring task must not spawn duplicates (open occurrences: ${open.length})`,
  )
  assert.equal(open[0].blocked_comment ?? '', '', 'the next occurrence must not inherit the edit')
})

test('next occurrence carries description, location and a shifted time block', async () => {
  const rec = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: {
      title: 'Smoke recurring block', repeat_interval: 'week', status: 'todo', user: admin.id,
      description: 'bring the forms', location: 'town hall',
      due_date: '2026-11-02T09:00:00.000Z', start_time: '2026-11-02T09:00:00.000Z', end_time: '2026-11-02T10:30:00.000Z',
    },
  })
  assert.equal(rec.status, 200, JSON.stringify(rec.data))

  const done = await api('PATCH', `/api/collections/tasks/records/${rec.data.id}`, { token: adminToken, body: { status: 'done' } })
  assert.equal(done.status, 200)

  const all = await recurringOccurrences('Smoke recurring block')
  const next = all.filter((t) => t.status !== 'done')
  assert.equal(next.length, 1, JSON.stringify(all.map((t) => ({ id: t.id, status: t.status, due_date: t.due_date }))))
  assert.equal(next[0].description, 'bring the forms')
  assert.equal(next[0].location, 'town hall')
  assert.equal(new Date(next[0].due_date).toISOString(), '2026-11-09T09:00:00.000Z')
  assert.equal(new Date(next[0].start_time).toISOString(), '2026-11-09T09:00:00.000Z')
  assert.equal(new Date(next[0].end_time).toISOString(), '2026-11-09T10:30:00.000Z')
})

test('reopening and completing a recurring task again does not duplicate the next occurrence', async () => {
  const all = await recurringOccurrences('Smoke recurring block')
  const doneOne = all.find((t) => t.status === 'done')
  assert.ok(doneOne)

  const reopen = await api('PATCH', `/api/collections/tasks/records/${doneOne.id}`, { token: adminToken, body: { status: 'todo' } })
  assert.equal(reopen.status, 200)
  const again = await api('PATCH', `/api/collections/tasks/records/${doneOne.id}`, { token: adminToken, body: { status: 'done' } })
  assert.equal(again.status, 200)

  const after = await recurringOccurrences('Smoke recurring block')
  const open = after.filter((t) => t.status !== 'done')
  assert.equal(open.length, 1, `reopen + complete must reuse the existing occurrence (open: ${open.length})`)
  assert.equal(after.length, 2, `expected the done task and one next occurrence, got ${after.length}`)
})

// --- 7a. Canonical record hooks (main.pb.js) -------------------------------
// The create/update hooks were registered as onRecordCreate('tasks', fn) —
// the pre-0.23 argument order — which registers nothing on PocketBase 0.23+.
// None of the defaults applied (a native create without status failed with
// "Cannot be blank"), start_time was never canonicalized and the GH#79 date
// sync never ran. These tests pin the model-level behaviour for both the
// native collection API and a custom route ($app.save path).
test('native task create applies canonical defaults and start_time := due_date', async () => {
  const created = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke canonical defaults', user: admin.id, due_date: '2026-11-02T09:00:00.000Z' },
  })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  assert.equal(created.data?.status, 'todo')
  assert.equal(created.data?.is_private, false)
  assert.equal(created.data?.flag, false)
  assert.equal(created.data?.all_day, false)
  assert.equal(new Date(created.data?.start_time).toISOString(), '2026-11-02T09:00:00.000Z')
})

test('native due_date change moves start_time/end_time; clearing due_date clears both (GH#79)', async () => {
  const created = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: {
      title: 'Smoke date sync', user: admin.id, status: 'todo',
      due_date: '2026-11-02T09:00:00.000Z', start_time: '2026-11-02T08:00:00.000Z', end_time: '2026-11-02T09:30:00.000Z',
    },
  })
  assert.equal(created.status, 200, JSON.stringify(created.data))

  const moved = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken, body: { due_date: '2026-11-03T09:00:00.000Z' } })
  assert.equal(moved.status, 200)
  assert.equal(new Date(moved.data?.start_time).toISOString(), '2026-11-03T08:00:00.000Z')
  assert.equal(new Date(moved.data?.end_time).toISOString(), '2026-11-03T09:30:00.000Z')

  const renamed = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken, body: { title: 'Smoke date sync renamed' } })
  assert.equal(renamed.status, 200)
  assert.equal(new Date(renamed.data?.start_time).toISOString(), '2026-11-03T08:00:00.000Z', 'unrelated edits must not touch the block')

  const explicit = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, {
    token: adminToken, body: { due_date: '2026-11-04T09:00:00.000Z', start_time: '2026-11-04T12:00:00.000Z' },
  })
  assert.equal(explicit.status, 200)
  assert.equal(new Date(explicit.data?.start_time).toISOString(), '2026-11-04T12:00:00.000Z', 'an explicit start_time wins over the sync')

  const cleared = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken, body: { due_date: null } })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.data?.due_date, '')
  assert.equal(cleared.data?.start_time, '')
  assert.equal(cleared.data?.end_time, '')
})

test('v1 update of due_date moves start_time too (custom route goes through the same model hook)', async () => {
  const created = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke v1 date sync', user: admin.id, status: 'todo', due_date: '2026-11-02T09:00:00.000Z' },
  })
  assert.equal(created.status, 200)
  assert.equal(new Date(created.data?.start_time).toISOString(), '2026-11-02T09:00:00.000Z')

  const upd = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'update', type: 'task', id: created.data.id, due_date: '2026-11-05T09:00:00.000Z' },
  })
  assert.equal(upd.status, 200, JSON.stringify(upd.data))
  const after = await api('GET', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken })
  assert.equal(new Date(after.data?.start_time).toISOString(), '2026-11-05T09:00:00.000Z')
})

test('label relation changes are mirrored into the legacy labels field', async () => {
  const label = await api('POST', '/api/collections/labels/records', {
    token: adminToken,
    body: { name: 'Smoke mirror label', color: '#336699', user: admin.id, owner: admin.id, family: admin.family_id, visibility: 'family' },
  })
  assert.equal(label.status, 200, JSON.stringify(label.data))
  const created = await api('POST', '/api/collections/tasks/records', {
    token: adminToken, body: { title: 'Smoke label mirror', user: admin.id, status: 'todo', label: [label.data.id] },
  })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  assert.deepEqual(created.data?.labels, [label.data.id])

  const removed = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken, body: { label: [] } })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.data?.labels, [])
})

test('native item create defaults quantity to 1 and completed to false', async () => {
  const created = await api('POST', '/api/collections/items/records', { token: adminToken, body: { title: 'Smoke item defaults', user: admin.id } })
  assert.equal(created.status, 200, JSON.stringify(created.data))
  assert.equal(created.data?.quantity, 1)
  assert.equal(created.data?.completed, false)
  assert.equal(created.data?.is_private, false)
})

// --- 7b. /api/v1 update action -----------------------------------------
test('v1 update action updates title/status/due_date on a task', async () => {
  const created = await api('POST', '/api/v1', {
    token: adminToken,
    body: { action: 'create', type: 'task', title: 'Smoke update me', status: 'todo' },
  })
  assert.equal(created.status, 201)
  assert.ok(created.data?.id, 'expected created task id')

  const upd = await api('POST', '/api/v1', {
    token: adminToken,
    body: {
      action: 'update', type: 'task', id: created.data.id,
      title: 'Smoke updated title', status: 'backlog', due_date: '2026-12-01T09:00:00.000Z',
    },
  })
  assert.equal(upd.status, 200)
  assert.equal(upd.data?.updated, true)
  assert.deepEqual((upd.data?.changed || []).slice().sort(), ['due_date', 'status', 'title'])

  const after = await api('GET', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken })
  assert.equal(after.data?.title, 'Smoke updated title')
  assert.equal(after.data?.status, 'backlog')
  assert.equal(new Date(after.data?.due_date).toISOString(), '2026-12-01T09:00:00.000Z')
})

// --- 7b2. GH#20: API token permission validation (live endpoint) ----------
test('api token create rejects unknown permissions and admin-only wildcards for members (GH#20)', async () => {
  for (const perm of ['admin:*', 'users:*', 'api_tokens:*', 'agents:*', 'families:*', 'xxx:*']) {
    const r = await api('POST', '/api/api-tokens', { token: adminToken, body: { name: 'smoke-perm', permissions: [perm] } })
    assert.equal(r.status, 400, `${perm}: ${JSON.stringify(r.data)}`)
  }
  for (const perm of ['tasks:*', '*']) {
    const r = await api('POST', '/api/api-tokens', { token: memberToken, body: { name: 'smoke-perm', permissions: [perm] } })
    assert.equal(r.status, 403, `member ${perm}: ${JSON.stringify(r.data)}`)
  }
  const ok = await api('POST', '/api/api-tokens', { token: memberToken, body: { name: 'smoke-perm', permissions: ['tasks:read'] } })
  assert.ok(ok.status === 200 || ok.status === 201, JSON.stringify(ok.data))
})

// --- 7c. #225: /api/v1 validation and create fields ------------------------
test('v1 create accepts priority/due_date and rejects invalid input (#225)', async () => {
  const created = await api('POST', '/api/v1', {
    token: adminToken,
    body: { action: 'create', type: 'task', title: 'Smoke v1 fields', priority: 'high', due_date: '2026-11-05T08:00:00.000Z', status: 'in_progress' },
  })
  assert.equal(created.status, 201, JSON.stringify(created.data))
  const rec = await getRecord('tasks', created.data.id)
  assert.equal(rec.data?.priority, 'high')
  assert.equal(rec.data?.status, 'in_progress', 'in_progress is stored as its own status')
  assert.equal(new Date(rec.data?.due_date).toISOString(), '2026-11-05T08:00:00.000Z')

  for (const [body, error] of [
    [{ status: 'doing' }, 'Invalid status'],
    [{ priority: 'urgent' }, 'Invalid priority'],
    [{ due_date: 'not a date' }, 'Invalid due_date'],
  ]) {
    const bad = await api('POST', '/api/v1', { token: adminToken, body: { action: 'create', type: 'task', title: 'Smoke bad', ...body } })
    assert.equal(bad.status, 400, JSON.stringify(body))
    assert.equal(bad.data?.error, error)
    const badUpd = await api('POST', '/api/v1', { token: adminToken, body: { action: 'update', type: 'task', id: created.data.id, ...body } })
    assert.equal(badUpd.status, 400, `update ${JSON.stringify(body)}`)
  }
})

test('v1 grocery create validates shop and assignee (#225)', async () => {
  for (const body of [{ shop_id: 'doesnotexist123' }, { assignee_id: 'doesnotexist123' }]) {
    const bad = await api('POST', '/api/v1', { token: adminToken, body: { action: 'create', type: 'grocery', title: 'Smoke bad grocery', ...body } })
    assert.equal(bad.status, 400, JSON.stringify(bad.data))
  }
})

test('v1 unknown ids are 404 for update/complete/assign/delete (#225)', async () => {
  for (const action of ['update', 'complete', 'assign', 'delete']) {
    const r = await api('POST', '/api/v1', { token: adminToken, body: { action, type: 'task', id: 'doesnotexist123', title: 'x' } })
    assert.equal(r.status, 404, `${action}: ${JSON.stringify(r.data)}`)
  }
})

test('v1 create cannot link under a task the caller cannot see (#225)', async () => {
  const hidden = await api('POST', '/api/collections/tasks/records', {
    token: memberToken, body: { title: 'Smoke member private parent', status: 'todo', is_private: true, user: member.id },
  })
  assert.equal(hidden.status, 200, JSON.stringify(hidden.data))
  const linked = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'create', type: 'task', title: 'Smoke sneaky child', linked_to: hidden.data.id },
  })
  assert.equal(linked.status, 404)
})

// --- 7d. #224: one task note across the app, /api/v1 and the calendar -------
test('v1 description reaches the ICS export and ICS descriptions reach the app note (#224)', async () => {
  const created = await api('POST', '/api/v1', {
    token: adminToken,
    body: { action: 'create', type: 'task', title: 'Smoke note sync', description: 'Bring the forms', due_date: '2026-11-06T09:00:00.000Z' },
  })
  assert.equal(created.status, 201)
  let rec = await getRecord('tasks', created.data.id)
  assert.equal(rec.data?.blocked_comment, 'Bring the forms')
  assert.equal(rec.data?.description, 'Bring the forms')
  const ics = await api('GET', '/api/ics-export', { token: adminToken })
  const text = typeof ics.data === 'string' ? ics.data : JSON.stringify(ics.data)
  assert.ok(text.includes('DESCRIPTION:Bring the forms'), 'v1 description exported to the calendar')

  // Editing the note in the app (blocked_comment) updates the calendar field.
  const edited = await api('PATCH', `/api/collections/tasks/records/${created.data.id}`, { token: adminToken, body: { blocked_comment: 'Bring the signed forms' } })
  assert.equal(edited.status, 200)
  assert.equal(edited.data?.description, 'Bring the signed forms')

  // An ICS-only description shows up as the app note.
  const viaIcsField = await api('POST', '/api/collections/tasks/records', {
    token: adminToken, body: { title: 'Smoke ics note', status: 'todo', user: admin.id, description: 'Room 3' },
  })
  assert.equal(viaIcsField.status, 200)
  assert.equal(viaIcsField.data?.blocked_comment, 'Room 3')
  const list = await api('POST', '/api/v1', { token: adminToken, body: { action: 'list', type: 'task', perPage: 500 } })
  const listed = (list.data?.items || []).find((e) => e.id === viaIcsField.data.id)
  assert.ok(listed, 'task listed by /api/v1')
  assert.equal(listed.description, 'Room 3')
})

// --- 7b. GH#88: /api/v1 add_subtask links both sides atomically ------------
// The transactional branch used the pre-0.23 txApp.dao()/saveRecord() API,
// which does not exist in PocketBase 0.40 — every call failed with a generic
// 400. Unknown ids must surface as 404, and re-linking must stay idempotent.
test('v1 add_subtask links child to parent atomically and idempotently (GH#88)', async () => {
  const parent = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'create', type: 'task', title: 'Smoke subtask parent' },
  })
  const child = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'create', type: 'task', title: 'Smoke subtask child' },
  })
  assert.equal(parent.status, 201)
  assert.equal(child.status, 201)

  const link = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'add_subtask', task_id: parent.data.id, subtask_id: child.data.id },
  })
  assert.equal(link.status, 200, JSON.stringify(link.data))
  assert.equal(link.data?.success, true)

  const p = await api('GET', `/api/collections/tasks/records/${parent.data.id}`, { token: adminToken })
  const c = await api('GET', `/api/collections/tasks/records/${child.data.id}`, { token: adminToken })
  assert.deepEqual(p.data?.subtask_ids, [child.data.id])
  assert.equal(c.data?.linked_to, parent.data.id)
  assert.equal(c.data?.linked_type, 'task')

  // Linking the same pair again must not duplicate the id on the parent.
  const again = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'add_subtask', task_id: parent.data.id, subtask_id: child.data.id },
  })
  assert.equal(again.status, 200)
  const p2 = await api('GET', `/api/collections/tasks/records/${parent.data.id}`, { token: adminToken })
  assert.deepEqual(p2.data?.subtask_ids, [child.data.id])

  // Unknown parent / child ids are 404s, not a generic "Something went wrong".
  const noParent = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'add_subtask', task_id: 'doesnotexist000', subtask_id: child.data.id },
  })
  assert.equal(noParent.status, 404)
  const noChild = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'add_subtask', task_id: parent.data.id, subtask_id: 'doesnotexist000' },
  })
  assert.equal(noChild.status, 404)

  // A task cannot be made its own subtask.
  const self = await api('POST', '/api/v1', {
    token: adminToken, body: { action: 'add_subtask', task_id: parent.data.id, subtask_id: parent.data.id },
  })
  assert.equal(self.status, 400)
})

// The same JSON-field pitfall broke the two other server-side subtask paths:
// POST /api/tasks/{id}/subtasks returned 500 after creating an orphan child,
// and /api/v1 create with linked_to returned a generic 400 after creating the
// child — in both cases the parent's subtask_ids stayed empty.
test('POST /api/tasks/{taskId}/subtasks creates the child and appends it to the parent', async () => {
  const parent = await api('POST', '/api/tasks', { token: adminToken, body: { title: 'Smoke route parent' } })
  assert.equal(parent.status, 201, JSON.stringify(parent.data))
  const first = await api('POST', `/api/tasks/${parent.data.id}/subtasks`, { token: adminToken, body: { title: 'Smoke route child 1' } })
  assert.equal(first.status, 201, JSON.stringify(first.data))
  const second = await api('POST', `/api/tasks/${parent.data.id}/subtasks`, { token: adminToken, body: { title: 'Smoke route child 2' } })
  assert.equal(second.status, 201, JSON.stringify(second.data))

  const p = await api('GET', `/api/collections/tasks/records/${parent.data.id}`, { token: adminToken })
  assert.deepEqual(p.data?.subtask_ids, [first.data.id, second.data.id])
  const c = await api('GET', `/api/collections/tasks/records/${first.data.id}`, { token: adminToken })
  assert.equal(c.data?.linked_to, parent.data.id)
  assert.equal(c.data?.linked_type, 'task')
})

test('v1 create with linked_to appends the new task to the parent subtask_ids', async () => {
  const parent = await api('POST', '/api/v1', { token: adminToken, body: { action: 'create', type: 'task', title: 'Smoke v1 parent' } })
  assert.equal(parent.status, 201)
  const child = await api('POST', '/api/v1', {
    token: adminToken,
    body: { action: 'create', type: 'task', title: 'Smoke v1 child', linked_to: parent.data.id, linked_type: 'task' },
  })
  assert.equal(child.status, 201, JSON.stringify(child.data))
  const p = await api('GET', `/api/collections/tasks/records/${parent.data.id}`, { token: adminToken })
  assert.deepEqual(p.data?.subtask_ids, [child.data.id])

  // Batch-deleting the child must remove it from the parent's list again
  // (the cleanup used to filter over raw bytes and never matched).
  const del = await api('POST', '/api/v1/tasks/batch-delete', { token: adminToken, body: { ids: [child.data.id] } })
  assert.equal(del.status, 200, JSON.stringify(del.data))
  const p2 = await api('GET', `/api/collections/tasks/records/${parent.data.id}`, { token: adminToken })
  assert.deepEqual(p2.data?.subtask_ids, [])
})

// --- 7c. GH#14: PATCH /api/tasks/{taskId} stamps completed_at --------------
// The fast-path update used to apply status BEFORE comparing the old status,
// so a todo→done transition never detected the change and completed_at stayed
// empty — completed tasks then dropped out of the Inbox "done today" counter.
test('PATCH /api/tasks sets completed_at on done and clears it on reopen (GH#14)', async () => {
  const created = await api('POST', '/api/tasks', {
    token: adminToken,
    body: { title: 'Smoke GH14 completed_at' },
  })
  assert.equal(created.status, 201)
  const taskId = created.data?.id
  assert.ok(taskId, 'expected created task id')
  assert.equal(created.data?.completed_at, null)

  // 1) todo → done must stamp completed_at and return it in the response.
  const done = await api('PATCH', `/api/tasks/${taskId}`, {
    token: adminToken,
    body: { status: 'done' },
  })
  assert.equal(done.status, 200)
  assert.equal(done.data?.status, 'done')
  assert.ok(done.data?.completed_at, `expected completed_at in PATCH response, got ${JSON.stringify(done.data)}`)

  const persisted = await api('GET', `/api/collections/tasks/records/${taskId}`, { token: adminToken })
  assert.equal(persisted.status, 200)
  assert.ok(persisted.data?.completed_at, 'expected completed_at persisted on the record')
  assert.equal(new Date(persisted.data.completed_at).toDateString(), new Date().toDateString())

  // 2) Re-open (done → todo) must clear completed_at so the task leaves the
  //    "done today" counter until it is completed again.
  const reopened = await api('PATCH', `/api/tasks/${taskId}`, {
    token: adminToken,
    body: { status: 'todo' },
  })
  assert.equal(reopened.status, 200)
  assert.equal(reopened.data?.completed_at, null)
  const afterReopen = await api('GET', `/api/collections/tasks/records/${taskId}`, { token: adminToken })
  // PB's native API serializes an unset date as '' (not null) — both must read
  // as "not completed", and the custom /api/tasks route returns null (GH#11).
  assert.ok(!afterReopen.data?.completed_at, `expected cleared, got ${JSON.stringify(afterReopen.data?.completed_at)}`)

  // 3) Re-completing the reopened task stamps completed_at again.
  const redone = await api('PATCH', `/api/tasks/${taskId}`, {
    token: adminToken,
    body: { status: 'done' },
  })
  assert.equal(redone.status, 200)
  assert.ok(redone.data?.completed_at, 'expected completed_at stamped again on re-completion')
})

// --- 8. ICS export -----------------------------------------------------
test('ICS export returns a valid VCALENDAR envelope', async () => {
  const r = await api('GET', '/api/ics-export', { token: adminToken })
  assert.equal(r.status, 200)
  const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data)
  assert.ok(text.includes('BEGIN:VCALENDAR'), 'expected VCALENDAR envelope')
  assert.ok(text.includes('VERSION:2.0'), 'expected ICAL version')
})

test('ICS export includes the due-date task as a VEVENT (GH#12, fixed)', async () => {
  const r = await api('GET', '/api/ics-export', { token: adminToken })
  const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data)
  assert.ok(text.includes('VEVENT'), 'expected at least one VEVENT')
})

// --- 8c. #232: one status vocabulary on the token/agent routes ----------
test('GET /api/agent/tasks accepts the four stored statuses and rejects the rest (#232)', async () => {
  const token = (await api('POST', '/api/api-tokens', { token: adminToken, body: { name: 'status-vocab', permissions: ['tasks:read', 'tasks:write'] } })).data?.token
  assert.ok(token, 'expected a member API token')
  // a backlog task and an in-progress task assigned to the admin so the filters have something to find
  const created = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke backlog task', status: 'backlog', is_private: false, user: admin.id, assigned_to: admin.id },
  })
  assert.equal(created.status, 200)
  const started = await api('POST', '/api/collections/tasks/records', {
    token: adminToken,
    body: { title: 'Smoke in-progress task', status: 'in_progress', is_private: false, user: admin.id, assigned_to: admin.id },
  })
  assert.equal(started.status, 200)

  const backlog = await api('GET', '/api/agent/tasks?status=backlog', { token })
  assert.equal(backlog.status, 200, 'backlog is a real status and must not be rejected')
  assert.ok(backlog.data.tasks.some((t) => t.id === created.data.id), 'the backlog filter finds the backlog task')

  const inProgress = await api('GET', '/api/agent/tasks?status=in_progress', { token })
  assert.equal(inProgress.status, 200, 'in_progress is a real stored status')
  assert.ok(inProgress.data.tasks.some((t) => t.id === started.data.id), 'the in_progress filter finds the in-progress task')

  const todo = await api('GET', '/api/agent/tasks?status=todo', { token })
  assert.equal(todo.status, 200)
  assert.ok(!todo.data.tasks.some((t) => t.id === started.data.id), 'in_progress is no longer an alias of todo')

  const badPatch = await api('PATCH', `/api/agent/tasks/${started.data.id}`, { token, body: { status: 'doing' } })
  assert.equal(badPatch.status, 400, 'agent task PATCH validates status against the vocabulary')
  const patched = await api('PATCH', `/api/agent/tasks/${started.data.id}`, { token, body: { status: 'done' } })
  assert.equal(patched.status, 200)
  assert.equal(patched.data?.status, 'done')

  for (const bogus of ['cancelled', 'doing']) {
    const r = await api('GET', `/api/agent/tasks?status=${bogus}`, { token })
    assert.equal(r.status, 400, `${bogus} is not a task status`)
  }
})

// --- 8d. #231: a label created without `family` gets the caller's family --
test('label created via the collection API without family defaults to the caller\'s family, and its tasks stay editable (#231)', async () => {
  assert.ok(memberToken && member?.id, 'expected member session')
  const label = await api('POST', '/api/collections/labels/records', {
    token: memberToken,
    body: { name: 'Smoke no-family label', color: '#0ea5e9', user: member.id, owner: member.id, visibility: 'family' },
  })
  assert.equal(label.status, 200, JSON.stringify(label.data))
  assert.equal(label.data.family, member.family_id, 'family must be filled from the caller')

  const task = await api('POST', '/api/collections/tasks/records', {
    token: memberToken,
    body: { title: 'Smoke task with no-family label', status: 'todo', is_private: false, user: member.id, label: [label.data.id], labels: [label.data.id] },
  })
  assert.equal(task.status, 200, 'creating a task with the label must pass the label.family rule')
  const edited = await api('PATCH', `/api/collections/tasks/records/${task.data.id}`, { token: memberToken, body: { title: 'Smoke task with no-family label (edited)' } })
  assert.equal(edited.status, 200, 'the owner must still be able to edit the task')

  // blanking the family on update is refilled as well
  const blanked = await api('PATCH', `/api/collections/labels/records/${label.data.id}`, { token: memberToken, body: { family: '' } })
  assert.equal(blanked.status, 200)
  assert.equal(blanked.data.family, member.family_id)
})

// --- 8e. #230: label/assignee validation on every write path -------------
let adminPrivateLabelId = null
test('labels and assignees are validated on ICS import, v1 and the agent dispatch, and a re-import keeps labels (#230)', async () => {
  // a private label of the admin: the member must not be able to attach it
  const priv = await api('POST', '/api/collections/labels/records', {
    token: adminToken,
    body: { name: 'Smoke admin private', color: '#111111', user: admin.id, owner: admin.id, family: admin.family_id, visibility: 'private' },
  })
  assert.equal(priv.status, 200, JSON.stringify(priv.data))
  adminPrivateLabelId = priv.data.id
  const fam = await api('POST', '/api/collections/labels/records', {
    token: memberToken,
    body: { name: 'Smoke member family label', color: '#222222', user: member.id, owner: member.id, family: member.family_id, visibility: 'family' },
  })
  assert.equal(fam.status, 200, JSON.stringify(fam.data))

  // ICS import: bulk options are request errors
  const badBulkLabel = await api('POST', '/api/ics-import', { token: memberToken, body: { events: [{ uid: 'smoke-230-a', title: 'A', start_time: '2026-11-10T09:00:00.000Z' }], options: { labels: [adminPrivateLabelId] } } })
  assert.equal(badBulkLabel.status, 403, JSON.stringify(badBulkLabel.data))
  const badBulkAssignee = await api('POST', '/api/ics-import', { token: memberToken, body: { events: [{ uid: 'smoke-230-a', title: 'A', start_time: '2026-11-10T09:00:00.000Z' }], options: { assignee: 'nobody000000000' } } })
  assert.equal(badBulkAssignee.status, 400, JSON.stringify(badBulkAssignee.data))

  // per-event problems are reported per event, the rest imports
  const mixed = await api('POST', '/api/ics-import', { token: memberToken, body: { events: [
    { uid: 'smoke-230-ok', title: 'Import ok', start_time: '2026-11-10T09:00:00.000Z', labels: [fam.data.id] },
    { uid: 'smoke-230-privlabel', title: 'Import private label', start_time: '2026-11-10T10:00:00.000Z', labels: [adminPrivateLabelId] },
    { uid: 'smoke-230-ghost', title: 'Import ghost assignee', start_time: '2026-11-10T11:00:00.000Z', assigned_to: 'nobody000000000' },
  ] } })
  assert.equal(mixed.status, 200, JSON.stringify(mixed.data))
  assert.equal(mixed.data.created, 1)
  assert.equal(mixed.data.errors.length, 2)
  assert.ok(mixed.data.errors.some((e) => e.uid === 'smoke-230-privlabel' && /label/i.test(e.error)))
  assert.ok(mixed.data.errors.some((e) => e.uid === 'smoke-230-ghost' && /assignee/i.test(e.error)))
  const byUid = await api('GET', `/api/collections/tasks/records?filter=${encodeURIComponent('uid = "smoke-230-ok"')}`, { token: memberToken })
  assert.equal(byUid.status, 200)
  assert.equal(byUid.data.items.length, 1)
  const importedId = byUid.data.items[0].id
  let imported = await getRecord('tasks', importedId, memberToken)
  assert.deepEqual(imported.data.labels, [fam.data.id])

  // re-import of the same uid without labels keeps the labels
  const again = await api('POST', '/api/ics-import', { token: memberToken, body: { events: [{ uid: 'smoke-230-ok', title: 'Import ok (edited)', start_time: '2026-11-10T09:30:00.000Z' }] } })
  assert.equal(again.status, 200)
  assert.equal(again.data.updated, 1)
  imported = await getRecord('tasks', importedId, memberToken)
  assert.deepEqual(imported.data.labels, [fam.data.id], 'a re-import without labels must not wipe the labels')
  assert.equal(imported.data.title, 'Import ok (edited)')

  // v1 update and create apply the same rule
  const v1Update = await api('POST', '/api/v1', { token: memberToken, body: { action: 'update', type: 'task', id: importedId, labels: [adminPrivateLabelId] } })
  assert.equal(v1Update.status, 403, JSON.stringify(v1Update.data))
  const v1Create = await api('POST', '/api/v1', { token: memberToken, body: { action: 'create', type: 'task', title: 'v1 with private label', labels: [adminPrivateLabelId] } })
  assert.equal(v1Create.status, 403, JSON.stringify(v1Create.data))
  const v1Ghost = await api('POST', '/api/v1', { token: memberToken, body: { action: 'create', type: 'task', title: 'v1 ghost label', labels: ['nolabel00000000'] } })
  assert.equal(v1Ghost.status, 400, JSON.stringify(v1Ghost.data))
})

test('ICS import maps simple RRULEs onto repeat_interval and keeps the rest raw (#257)', async () => {
  const res = await api('POST', '/api/ics-import', { token: memberToken, body: { events: [
    { uid: 'smoke-257-weekly', title: 'Weekly import', start_time: '2026-11-09T08:00:00.000Z', end_time: '2026-11-09T09:00:00.000Z', all_day: false, rrule: 'FREQ=WEEKLY;BYDAY=MO' },
    { uid: 'smoke-257-allday', title: 'Monthly weekday import', start_time: '2026-11-10T00:00:00.000Z', end_time: '2026-11-11T00:00:00.000Z', all_day: true, rrule: 'FREQ=MONTHLY;BYDAY=2TU' },
    { uid: 'smoke-257-complex', title: 'Every other week import', start_time: '2026-11-11T08:00:00.000Z', all_day: false, rrule: 'FREQ=WEEKLY;INTERVAL=2' },
  ] } })
  assert.equal(res.status, 200, JSON.stringify(res.data))
  assert.equal(res.data.created, 3, JSON.stringify(res.data))

  const byUid = async (uid) => {
    const r = await api('GET', `/api/collections/tasks/records?filter=${encodeURIComponent(`uid = "${uid}"`)}`, { token: memberToken })
    assert.equal(r.status, 200)
    assert.equal(r.data.items.length, 1, uid)
    return r.data.items[0]
  }
  const weekly = await byUid('smoke-257-weekly')
  assert.equal(weekly.repeat_interval, 'week')
  assert.equal(weekly.rrule || '', '')
  assert.match(weekly.due_date, /^2026-11-09 08:00:00/)
  const monthly = await byUid('smoke-257-allday')
  assert.equal(monthly.repeat_interval, 'month_weekday')
  assert.match(monthly.due_date, /^2026-11-10 00:00:00/)
  const complex = await byUid('smoke-257-complex')
  assert.equal(complex.repeat_interval || '', '')
  assert.equal(complex.rrule, 'FREQ=WEEKLY;INTERVAL=2')

  // Completing the mapped series creates the next occurrence like an app task.
  const done = await api('PATCH', `/api/collections/tasks/records/${weekly.id}`, { token: memberToken, body: { status: 'done' } })
  assert.equal(done.status, 200, JSON.stringify(done.data))
  const next = await api('GET', `/api/collections/tasks/records?filter=${encodeURIComponent('title = "Weekly import" && status = "todo"')}`, { token: memberToken })
  assert.equal(next.data.items.length, 1, JSON.stringify(next.data))
  assert.match(next.data.items[0].due_date, /^2026-11-16 08:00:00/)
})

// --- 8f. Private-item access matrix (tasks AND groceries) -----------------
// A member's private task and private grocery must be reachable by that
// member only. Everyone else -- another family member, the family admin, the
// admin's agent key and a user from an unrelated family -- is refused on the
// native collection API and on every custom route, by known id, not merely
// hidden in the UI.
test('private tasks and groceries: only the owner can list, read, change or delete them', async () => {
  assert.ok(memberToken && adminToken, 'expected member and admin sessions')
  // The owner's private records.
  const ptask = await api('POST', '/api/collections/tasks/records', {
    token: memberToken, body: { title: 'Matrix private task', status: 'todo', is_private: true, user: member.id },
  })
  assert.equal(ptask.status, 200, JSON.stringify(ptask.data))
  const pitem = await api('POST', '/api/collections/items/records', {
    token: memberToken, body: { title: 'Matrix private grocery', quantity: 1, is_private: true, user: member.id },
  })
  assert.equal(pitem.status, 200, JSON.stringify(pitem.data))
  const ids = new Set([ptask.data.id, pitem.data.id])

  // Identities that must NOT get in.
  const member2 = await registerDisposableMember('matrix-member2@smoke.test', 'Matrix Member Two')
  // An unrelated family. No API can create one once setup is done (the
  // privilege guard blocks family_id/role/member_status even for a
  // superuser), so it is seeded into this disposable test database, reusing
  // the password hash of member2 ('password123').
  assert.ok(process.env.SMOKE_DB, 'SMOKE_DB from scripts/pb-smoke.sh')
  execFileSync('python3', ['-c', `
import secrets, sqlite3, sys
db = sqlite3.connect(sys.argv[1]); rid = lambda: secrets.token_hex(8)[:15]
pw = db.execute("SELECT password FROM users WHERE email = 'matrix-member2@smoke.test'").fetchone()[0]
uid, fid, ts = rid(), rid(), '2026-01-01 00:00:00.000Z'
db.execute("INSERT INTO users (id, email, emailVisibility, verified, name, password, tokenKey, created, updated, role, family_id, member_type, member_status, language) VALUES (?, 'matrix-other@smoke.test', 0, 1, 'Matrix Other', ?, ?, ?, ?, 'admin', ?, 'human', 'active', 'en')", (uid, pw, secrets.token_hex(25), ts, ts, fid))
db.execute("INSERT INTO families (id, name, created_by) VALUES (?, 'Matrix other family', ?)", (fid, uid))
db.commit()
`, process.env.SMOKE_DB])
  const other = await auth('matrix-other@smoke.test', 'password123')
  const key = await api('POST', '/api/agent/keys', { token: adminToken, body: { name: 'smoke-matrix', scopes: ['entries:read', 'entries:write'] } })
  assert.equal(key.status, 201, JSON.stringify(key.data))
  const agentKey = key.data.key

  const outsiders = [['family admin', adminToken], ['family member', member2.token], ['other family', other.token]]
  const ok = (r) => r.status >= 200 && r.status < 300
  const listed = (body) => {
    const arr = Array.isArray(body) ? body : (body?.items || [])
    return arr.filter((e) => ids.has(e.id)).map((e) => e.id)
  }

  for (const [who, token] of outsiders) {
    for (const [collection, id] of [['tasks', ptask.data.id], ['items', pitem.data.id]]) {
      assert.ok(!ok(await api('GET', `/api/collections/${collection}/records/${id}`, { token })), `${who}: native view ${collection}`)
      assert.ok(!ok(await api('PATCH', `/api/collections/${collection}/records/${id}`, { token, body: { title: 'hijacked' } })), `${who}: native update ${collection}`)
      assert.ok(!ok(await api('DELETE', `/api/collections/${collection}/records/${id}`, { token })), `${who}: native delete ${collection}`)
      const list = await api('GET', `/api/collections/${collection}/records?perPage=500`, { token })
      assert.deepEqual(listed(list.data), [], `${who}: native list ${collection}`)
    }
    assert.deepEqual(listed((await api('GET', '/api/entries', { token })).data), [], `${who}: /api/entries`)
    const boot = (await api('GET', '/api/bootstrap', { token })).data || {}
    assert.deepEqual([...(boot.tasks || []), ...(boot.items || [])].filter((r) => ids.has(r.id)), [], `${who}: /api/bootstrap`)
    assert.deepEqual(listed((await api('POST', '/api/v1', { token, body: { action: 'list', perPage: 500 } })).data), [], `${who}: /api/v1 list`)
    for (const [type, id] of [['task', ptask.data.id], ['grocery', pitem.data.id]]) {
      for (const action of ['complete', 'assign', 'update', 'delete']) {
        const r = await api('POST', '/api/v1', { token, body: { action, type, id, title: 'hijacked', assignee_id: member.id } })
        assert.equal(r.status, 404, `${who}: /api/v1 ${action} ${type} -> ${r.status} ${JSON.stringify(r.data)}`)
      }
    }
    const ics = await api('GET', '/api/ics-export', { token })
    assert.ok(!String(typeof ics.data === 'string' ? ics.data : JSON.stringify(ics.data)).includes('Matrix private task'), `${who}: ICS export`)
  }

  // The admin's agent key acts as the admin: refused exactly like the admin.
  for (const [type, id] of [['task', ptask.data.id], ['grocery', pitem.data.id]]) {
    for (const body of [
      { action: 'read', type, id },
      { action: 'update', type, id, title: 'hijacked' },
      { action: 'complete', type, id },
      { action: 'assign', type, id, assignee_id: member.id },
      { action: 'set_labels', type, id, labels: [] },
      { action: 'delete', type, id },
    ]) {
      const r = await api('POST', '/api/agent/dispatch', { token: agentKey, body })
      assert.ok(r.status === 403 || r.status === 404, `agent: ${body.action} ${type} -> ${r.status} ${JSON.stringify(r.data)}`)
    }
  }
  const agentDue = await api('POST', '/api/agent/dispatch', { token: agentKey, body: { action: 'set_due_date', id: ptask.data.id, due_date: '2030-01-01' } })
  assert.ok(agentDue.status === 403 || agentDue.status === 404, `agent: set_due_date -> ${agentDue.status}`)
  assert.deepEqual(listed((await api('POST', '/api/agent/dispatch', { token: agentKey, body: { action: 'read' } })).data), [], 'agent: POST dispatch list')
  assert.deepEqual(listed((await api('GET', '/api/agent/dispatch', { token: agentKey })).data), [], 'agent: GET dispatch list')
  // Unknown ids answer 404, not a server error.
  for (const action of ['read', 'update', 'complete', 'assign', 'delete']) {
    const r = await api('POST', '/api/agent/dispatch', { token: agentKey, body: { action, type: 'grocery', id: 'doesnotexist123', title: 'x', assignee_id: member.id } })
    assert.equal(r.status, 404, `agent: unknown id ${action} -> ${r.status} ${JSON.stringify(r.data)}`)
  }

  // The owner still has full access, and nothing was changed by the attempts.
  for (const [collection, id, title] of [['tasks', ptask.data.id, 'Matrix private task'], ['items', pitem.data.id, 'Matrix private grocery']]) {
    const r = await api('GET', `/api/collections/${collection}/records/${id}`, { token: memberToken })
    assert.equal(r.status, 200, `owner: view ${collection}`)
    assert.equal(r.data.title, title, `owner: ${collection} unchanged`)
    assert.ok(!r.data.completed && r.data.status !== 'done', `owner: ${collection} not completed by an outsider`)
  }
  assert.deepEqual(listed((await api('GET', '/api/entries', { token: memberToken })).data).sort(), [...ids].sort(), 'owner: /api/entries lists both')
  const ownerUpdate = await api('POST', '/api/v1', { token: memberToken, body: { action: 'update', type: 'grocery', id: pitem.data.id, title: 'Matrix private grocery (owner edit)' } })
  assert.equal(ownerUpdate.status, 200, 'owner: /api/v1 update grocery')
  await api('POST', `/api/agent/keys/${key.data.id}/revoke`, { token: adminToken })
})

// Grocery labels are a JSON field: the listing filter must read them as data
// (getString + JSON.parse), not as the raw bytes record.get() returns.
test('/api/entries label filter matches groceries by label id', async () => {
  const label = await api('POST', '/api/collections/labels/records', {
    token: memberToken, body: { name: 'Matrix grocery label', color: '#f59e0b', user: member.id, owner: member.id, family: member.family_id, visibility: 'family' },
  })
  assert.equal(label.status, 200, JSON.stringify(label.data))
  const item = await api('POST', '/api/collections/items/records', {
    token: memberToken, body: { title: 'Matrix labelled grocery', quantity: 1, user: member.id, labels: [label.data.id] },
  })
  assert.equal(item.status, 200, JSON.stringify(item.data))
  const r = await api('GET', `/api/entries?type=grocery&label=${label.data.id}`, { token: memberToken })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.map((e) => e.id), [item.data.id])
  assert.deepEqual(r.data[0].labels, [label.data.id])
})

// --- 8g. #241: no subtask cycles, whichever route writes the link ----------
test('the server refuses self-links and cyclic or nested parent links (#241)', async () => {
  const mk = async (title, extra = {}) => {
    const r = await api('POST', '/api/collections/tasks/records', { token: adminToken, body: { title, status: 'todo', user: admin.id, ...extra } })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    return r.data.id
  }
  const a = await mk('Cycle A')
  const b = await mk('Cycle B', { linked_to: a, linked_type: 'task' })
  const c = await mk('Cycle C')
  // A -> B -> A
  const cyc = await api('PATCH', `/api/collections/tasks/records/${a}`, { token: adminToken, body: { linked_to: b, linked_type: 'task' } })
  assert.equal(cyc.status, 400, `A under its own subtask must fail: ${JSON.stringify(cyc.data)}`)
  const self = await api('PATCH', `/api/collections/tasks/records/${c}`, { token: adminToken, body: { linked_to: c, linked_type: 'task' } })
  assert.equal(self.status, 400, 'self-link must fail')
  const nested = await api('POST', '/api/collections/tasks/records', { token: adminToken, body: { title: 'Cycle D', status: 'todo', user: admin.id, linked_to: b, linked_type: 'task' } })
  assert.equal(nested.status, 400, 'a subtask cannot get subtasks')
  const viaV1 = await api('POST', '/api/v1', { token: adminToken, body: { action: 'add_subtask', task_id: b, subtask_id: a } })
  // a refusal from the record hook is a client error, not a 500 (lib/errors.js passes the 4xx through)
  assert.equal(viaV1.status, 400, `/api/v1 add_subtask must refuse A -> B -> A with 400: ${viaV1.status} ${JSON.stringify(viaV1.data)}`)
  assert.match(String(viaV1.data?.error || ''), /subtask/i)
  const viaRoute = await api('POST', `/api/tasks/${b}/subtasks`, { token: adminToken, body: { title: 'Cycle E' } })
  assert.equal(viaRoute.status, 400, `POST /api/tasks/{subtask}/subtasks must answer 400: ${viaRoute.status} ${JSON.stringify(viaRoute.data)}`)
  const after = await api('GET', `/api/collections/tasks/records/${a}`, { token: adminToken })
  assert.equal(after.data.linked_to, '', 'A is still top-level')
  // a valid link still works
  const ok = await api('PATCH', `/api/collections/tasks/records/${c}`, { token: adminToken, body: { linked_to: a, linked_type: 'task' } })
  assert.equal(ok.status, 200, JSON.stringify(ok.data))

  // /api/v1 create with linked_to (documented as the parent task id) must
  // produce a real subtask - linked_type 'task' - and the guard must treat a
  // type-less child as a subtask too, or A -> B -> A is possible again.
  const parent = await mk('Cycle P')
  const child = await api('POST', '/api/v1', { token: adminToken, body: { action: 'create', type: 'task', title: 'Cycle Q', linked_to: parent } })
  assert.equal(child.status, 201, JSON.stringify(child.data))
  const childRec = await getRecord('tasks', child.data.id)
  assert.equal(childRec.data.linked_to, parent)
  assert.equal(childRec.data.linked_type, 'task', 'a v1-created child is a subtask the app can see')
  const cycle2 = await api('PATCH', `/api/collections/tasks/records/${parent}`, { token: adminToken, body: { linked_to: child.data.id, linked_type: 'task' } })
  assert.equal(cycle2.status, 400, `P under its v1-created subtask must fail: ${JSON.stringify(cycle2.data)}`)
  // a type-less child written directly is caught as well
  const typeless = await mk('Cycle R')
  const link = await api('PATCH', `/api/collections/tasks/records/${typeless}`, { token: adminToken, body: { linked_to: parent } })
  assert.equal(link.status, 200, JSON.stringify(link.data))
  const cycle3 = await api('PATCH', `/api/collections/tasks/records/${parent}`, { token: adminToken, body: { linked_to: typeless, linked_type: 'task' } })
  assert.equal(cycle3.status, 400, `P under a type-less child must fail: ${JSON.stringify(cycle3.data)}`)
})

// --- 8h. #240: completed_by is the person who completed it ----------------
test('completed_by records who completed the task on /api/v1 and the agent dispatch (#240)', async () => {
  const t = await api('POST', '/api/collections/tasks/records', { token: adminToken, body: { title: 'Completed-by task', status: 'todo', user: admin.id, assigned_to: admin.id, is_private: false } })
  assert.equal(t.status, 200, JSON.stringify(t.data))
  // assigned to the admin, completed by the member
  const done = await api('POST', '/api/v1', { token: memberToken, body: { action: 'complete', type: 'task', id: t.data.id } })
  assert.equal(done.status, 200, JSON.stringify(done.data))
  assert.equal((await getRecord('tasks', t.data.id)).data.completed_by, member.id)
  const reopened = await api('POST', '/api/v1', { token: memberToken, body: { action: 'update', type: 'task', id: t.data.id, status: 'todo' } })
  assert.equal(reopened.status, 200)
  assert.equal((await getRecord('tasks', t.data.id)).data.completed_by, '')
  const key = await api('POST', '/api/agent/keys', { token: adminToken, body: { name: 'smoke-completed-by', scopes: ['entries:read', 'entries:write'] } })
  const viaAgent = await api('POST', '/api/agent/dispatch', { token: key.data.key, body: { action: 'complete', type: 'task', id: t.data.id } })
  assert.equal(viaAgent.status, 200, JSON.stringify(viaAgent.data))
  assert.equal((await getRecord('tasks', t.data.id)).data.completed_by, admin.id, 'agent completes on behalf of its owner')
  await api('POST', `/api/agent/keys/${key.data.id}/revoke`, { token: adminToken })
})

// --- 8i. #236: an admin cannot mint a token that acts as a human member ---
test('an admin cannot create an API token for a human member (it would bypass their privacy) (#236)', async () => {
  const minted = await api('POST', `/api/members/${member.id}/token`, { token: adminToken })
  assert.equal(minted.status, 403, `admin minting a token for a human member must fail: ${JSON.stringify(minted.data)}`)
  assert.ok(!minted.data?.token, 'no raw token returned')
  const own = await api('POST', `/api/members/${admin.id}/token`, { token: adminToken })
  assert.ok(own.status === 200 || own.status === 201, `admin may mint their own: ${own.status}`)
  const byMember = await api('POST', `/api/members/${admin.id}/token`, { token: memberToken })
  assert.equal(byMember.status, 403, 'members cannot mint tokens for others')
})

// --- 8j. A blocked member is refused on every /api/ route --------
test('a blocked member with a valid session is refused on custom routes too', async () => {
  const blocked = await registerDisposableMember('blocked-gate@smoke.test', 'Blocked Gate')
  const st = await api('POST', '/api/v1', { token: adminToken, body: { action: 'set_user_block', user_id: blocked.user.id, blocked: true } })
  assert.equal(st.status, 200, JSON.stringify(st.data))
  for (const [method, path, body] of [
    ['GET', '/api/bootstrap'], ['GET', '/api/entries'], ['POST', '/api/tasks', { title: 'blocked creates' }],
    ['GET', '/api/ics-export'], ['GET', '/api/api-tokens'], ['POST', '/api/api-tokens', { name: 'x', permissions: ['tasks:read'] }],
    ['POST', '/api/v1', { action: 'list' }], ['GET', '/api/collections/tasks/records'], ['POST', '/api/agent/keys', { name: 'k', scopes: ['entries:read'] }],
  ]) {
    const r = await api(method, path, { token: blocked.token, body })
    assert.equal(r.status, 403, `${method} ${path} -> ${r.status} ${JSON.stringify(r.data)}`)
  }
  // the routes that must stay reachable
  assert.equal((await api('GET', '/api/health', { token: blocked.token })).status, 200)
  assert.equal((await api('GET', '/api/setup-status', { token: blocked.token })).status, 200)
})

// --- 8k. goals / rewards / app_settings are owner-bound ----------
test('another member cannot change or delete my goals and rewards, nor list my settings', async () => {
  const other = await registerDisposableMember('owner-bound-other@smoke.test', 'Other Member')
  for (const [coll, body] of [
    ['goals', { title: 'Owner-bound goal', goal: 'Owner-bound goal', points_required: 5, user: member.id, status: 'active' }],
    ['rewards', { title: 'Owner-bound reward', user: member.id, points: 1, reason: 'smoke' }],
  ]) {
    const rec = await api('POST', `/api/collections/${coll}/records`, { token: memberToken, body })
    assert.equal(rec.status, 200, `${coll}: ${JSON.stringify(rec.data)}`)
    const upd = await api('PATCH', `/api/collections/${coll}/records/${rec.data.id}`, { token: other.token, body: { title: 'hijacked' } })
    assert.ok(upd.status === 403 || upd.status === 404, `${coll} update by another member -> ${upd.status}`)
    const del = await api('DELETE', `/api/collections/${coll}/records/${rec.data.id}`, { token: other.token })
    assert.ok(del.status === 403 || del.status === 404, `${coll} delete by another member -> ${del.status}`)
    const own = await api('PATCH', `/api/collections/${coll}/records/${rec.data.id}`, { token: memberToken, body: { title: 'Edited by owner' } })
    assert.equal(own.status, 200, `${coll} owner update`)
  }
  // make sure the member has a settings row (the unique index may say it exists already)
  await api('POST', '/api/collections/app_settings/records', { token: memberToken, body: { user: member.id, language: 'en' } })
  const mine = await api('GET', '/api/collections/app_settings/records?perPage=200', { token: memberToken })
  assert.ok((mine.data.items || []).some((r) => r.user === member.id), 'the member has a settings row to leak')
  const list = await api('GET', '/api/collections/app_settings/records?perPage=200', { token: other.token })
  assert.equal(list.status, 200)
  assert.deepEqual((list.data.items || []).filter((r) => r.user !== other.user.id), [], 'only own settings are listed')
})

// --- 9. Password change ------------------------------------------------
test('member can change their password (PATCH with oldPassword)', async () => {
  const r = await api('PATCH', `/api/collections/users/records/${member.id}`, {
    token: memberToken,
    body: { oldPassword: 'password123', password: 'newpassword123', passwordConfirm: 'newpassword123' },
  })
  assert.equal(r.status, 200)
})

test('old token is rejected after the password change (authTokenKey rotation, GH#66)', async () => {
  // The client re-authenticates after a self password change because PB rotates
  // the authTokenKey and the pre-change token stops working immediately.
  const r = await api('GET', `/api/collections/users/records/${member.id}`, { token: memberToken })
  assert.ok(r.status === 401 || r.status === 404, `expected old token to be rejected, got ${r.status}`)
})

test('member authenticates with the new password', async () => {
  const a = await auth('member@smoke.test', 'newpassword123')
  assert.ok(a.token, 'expected token with new password')
  memberToken = a.token
})

// --- 10. Companion endpoints (GH#8) ------------------------------------
// Helpers are require()d inside the handlers, so these must no longer 500
// with `ReferenceError: _companionRequireAuth is not defined`.
test('companion device registration succeeds (GH#8)', async () => {
  const r = await api('POST', '/api/companion/devices/register', {
    token: memberToken,
    body: { deviceId: 'smoke-device-1', deviceName: 'Smoke Phone', platform: 'ios', osVersion: '18', appVersion: '0.3.0' },
  })
  assert.ok(r.status === 201 || r.status === 200, `expected 2xx, got ${r.status} ${JSON.stringify(r.data)}`)
  assert.equal(r.data?.ok, true)
  assert.equal(r.data?.device?.deviceId, 'smoke-device-1')

  // Re-registering the same device updates the row instead of adding one, and
  // a device id with filter metacharacters is matched as plain data.
  const again = await api('POST', '/api/companion/devices/register', {
    token: memberToken,
    body: { deviceId: 'smoke-device-1', deviceName: 'Smoke Phone 2', platform: 'ios', osVersion: '18', appVersion: '0.3.1' },
  })
  assert.equal(again.status, 200, JSON.stringify(again.data))
  assert.equal(again.data?.created, false)
  const odd = await api('POST', '/api/companion/devices/register', {
    token: memberToken,
    body: { deviceId: 'odd"id\\ && user = "x"', deviceName: 'Odd', platform: 'android', osVersion: '15', appVersion: '0.3.1' },
  })
  assert.equal(odd.status, 201, JSON.stringify(odd.data))
  assert.equal(odd.data?.device?.deviceId, 'odd"id\\ && user = "x"')
  const mine = await api('GET', '/api/collections/companion_devices/records?perPage=50', { token: memberToken })
  assert.equal((mine.data?.items || []).filter((d) => d.device_id === 'smoke-device-1').length, 1)
})

test('companion test notification succeeds (GH#8)', async () => {
  const r = await api('POST', '/api/companion/notifications/test', {
    token: memberToken,
    body: { deviceId: 'smoke-device-1', title: 'Smoke title', body: 'Smoke body', type: 'task' },
  })
  assert.equal(r.status, 201, `expected 201, got ${r.status} ${JSON.stringify(r.data)}`)
  assert.equal(r.data?.ok, true)
  assert.equal(r.data?.notification?.title, 'Smoke title')
  assert.equal(r.data?.notification?.deviceId, 'smoke-device-1')
})

// --- 11. OpenAPI paths vs registered routes (GH#65 parity gate) --------
// The documented spec (GET /api/openapi.json) must match the routes that are
// actually registered by the repo's hooks. Two independent sources of truth:
//   1. Hook registry: routes exported by the hooks (routerAdd/routerGet/... in
//      the auto-loaded pb_hooks/*.pb.js files) plus PocketBase-native CRUD
//      (the spec deliberately documents the generic /collections/{collection}
//      /records surface) — every documented path must be registered and every
//      hook-registered route must be documented (vice versa).
//   2. Live probe: every documented path must ANSWER on the live server (any
//      status except 404 proves the route pattern exists; 404 means the route
//      is NOT registered). Placeholder params probe the route pattern, not a
//      specific record; PB-native {collection}/records/{id} is probed via its
//      parent list route because a missing record id legitimately 404s.
// This keeps the spec from documenting routes that do not exist.

// PocketBase auto-registers these native collection CRUD routes (not via hooks),
// with these HTTP methods (PB 0.35 core API).
const PB_NATIVE_METHODS = {
  '/api/collections/{collection}/records': ['get', 'post'],
  '/api/collections/{collection}/records/{id}': ['get', 'patch', 'delete'],
}
const PB_NATIVE_PATHS = Object.keys(PB_NATIVE_METHODS)

// HTTP methods the parity gate tracks. routerAdd accepts arbitrary method tokens;
// 'ANY' is a router helper for all standard methods, not a real HTTP method.
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options'])

// Normalize a route path for comparison: PB echo uses :param and {param} forms.
function normPath(p) {
  return p.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}')
}

// Routes registered by the repo's hooks: scan the auto-loaded pb_hooks/*.pb.js
// files (PocketBase loads exactly these — top-level *.pb.js — nothing else) for
// routerAdd('METHOD','/path'), routerGet('/path'), routerPost('/path'), etc.
// Returns Map<full path, Set<http method>>.
function hookRegistered() {
  const hooksDir = fileURLToPath(new URL('../../pb_hooks', import.meta.url))
  const routes = new Map()
  const reAdd = /routerAdd\(\s*['"]([A-Za-z]+)['"]\s*,\s*['"]([^'"]+)['"]/g
  const reVerb = /router(Get|Post|Put|Patch|Delete|Any|Head|Options)\(\s*['"]([^'"]+)['"]/g
  for (const f of readdirSync(hooksDir).filter((f) => f.endsWith('.pb.js'))) {
    const src = readFileSync(new URL(`../../pb_hooks/${f}`, import.meta.url), 'utf8')
    let m
    while ((m = reAdd.exec(src))) {
      const method = m[1].toLowerCase()
      if (!HTTP_METHODS.has(method)) continue
      const path = normPath(m[2])
      if (!routes.has(path)) routes.set(path, new Set())
      routes.get(path).add(method)
    }
    while ((m = reVerb.exec(src))) {
      const method = m[1].toLowerCase()
      if (!HTTP_METHODS.has(method)) continue
      const path = normPath(m[2])
      if (!routes.has(path)) routes.set(path, new Set())
      routes.get(path).add(method)
    }
  }
  return routes
}

// Resolve a documented spec path to the absolute URL path the server serves it
// at, using the spec's first server URL as the base (e.g. "/api").
function resolveSpecPath(spec, p) {
  const base = spec.servers?.[0]?.url?.replace(/\/+$/, '') || '/api'
  return normPath((base.startsWith('http') ? new URL(base).pathname.replace(/\/+$/, '') : base) + p)
}

// Build a URL that hits the documented route pattern rather than a specific
// record: path params become placeholder values ({collection} -> a real
// collection so PB-native list routes answer).
function probeUrlFor(full) {
  return full.replace(/\{collection\}/g, 'tasks').replace(/\{[^}]+?\}/g, '__probe__')
}

test('openapi.json serves a valid spec with paths', async () => {
  const r = await api('GET', '/api/openapi.json')
  assert.equal(r.status, 200)
  assert.ok(r.data?.openapi, 'expected openapi version')
  assert.ok(r.data?.paths && Object.keys(r.data.paths).length > 0, 'expected documented paths')
})

test('every documented OpenAPI path is registered (GH#65)', async () => {
  const r = await api('GET', '/api/openapi.json')
  assert.equal(r.status, 200)
  const spec = r.data
  const paths = Object.keys(spec?.paths || {})
  assert.ok(paths.length > 0, 'expected documented paths')

  // Static: every documented path must be registered by a hook or by PB-native
  // collection CRUD, and every documented method must be registered for it.
  const registered = hookRegistered()
  const missing = []        // path not registered at all
  const missingMethod = []  // path registered, but a documented method is not
  for (const p of paths) {
    const full = resolveSpecPath(spec, p)
    const methods = Object.keys(spec.paths[p]).filter((k) => HTTP_METHODS.has(k.toLowerCase()))
    const nativeMethods = PB_NATIVE_METHODS[full]
    const hookMethods = registered.get(full)
    if (!nativeMethods && !hookMethods) {
      missing.push(`${p} (served at ${full})`)
      continue
    }
    const registeredMethods = nativeMethods || [...hookMethods]
    for (const k of methods) {
      if (!registeredMethods.includes(k.toLowerCase())) {
        missingMethod.push(`${k.toUpperCase()} ${full} — hook registers: ${(hookMethods ? [...hookMethods].sort().join(',') : 'PB-native only')}`)
      }
    }
  }
  assert.deepEqual(missing, [], 'documented OpenAPI paths that are NOT registered (missing from hooks or PB-native CRUD)')
  assert.deepEqual(missingMethod, [], 'documented OpenAPI methods that are NOT registered for an existing path')

  // Live probe: every documented method of every documented path must ANSWER on
  // the live server. Any status except 404 proves the route pattern exists
  // (401/400/500 still mean "registered"); 404 means the route is NOT there.
  const failures = []
  for (const p of paths) {
    const full = resolveSpecPath(spec, p)
    const methods = Object.keys(spec.paths[p]).filter((k) => HTTP_METHODS.has(k.toLowerCase()))
    for (const k of methods) {
      const method = k.toUpperCase()
      let url = probeUrlFor(full)
      // PB-native item route: probe the parent list route (a missing record id
      // legitimately 404s regardless of whether the route is registered).
      if (full === '/api/collections/{collection}/records/{id}') {
        if (method !== 'GET') continue
        url = '/api/collections/tasks/records'
      }
      const res = await fetch(BASE + url, { method, headers: { Accept: '*/*' } })
      if (res.status === 404) failures.push(`${method} ${url} -> 404`)
    }
  }
  assert.deepEqual(failures, [], 'documented OpenAPI paths/methods that answered 404 on the live server')
})

test('every hook-registered route is documented (GH#65, vice versa)', async () => {
  const r = await api('GET', '/api/openapi.json')
  assert.equal(r.status, 200)
  const documented = new Map()
  for (const [p, item] of Object.entries(r.data?.paths || {})) {
    documented.set(
      resolveSpecPath(r.data, p),
      new Set(Object.keys(item).filter((k) => HTTP_METHODS.has(k.toLowerCase())).map((k) => k.toLowerCase())),
    )
  }
  const registered = hookRegistered()
  const missingPath = []    // hook route not documented at all
  const missingMethod = []  // hook route documented, but a hook method is not
  for (const [rp, methods] of registered) {
    if (PB_NATIVE_METHODS[rp]) continue // PB-native generic surface is not a hook route
    const docMethods = documented.get(rp)
    if (!docMethods) {
      missingPath.push(rp)
      continue
    }
    for (const meth of methods) {
      if (!docMethods.has(meth)) missingMethod.push(`${meth.toUpperCase()} ${rp}`)
    }
  }
  assert.deepEqual(missingPath, [], 'hook-registered routes that are NOT documented in /api/openapi.json')
  assert.deepEqual(missingMethod, [], 'hook-registered methods that are NOT documented for an existing path')
})
test('docs page (GET /api/docs) references only vendored swagger-ui assets', async () => {
  const r = await api('GET', '/api/docs')
  assert.equal(r.status, 200)
  const html = typeof r.data === 'string' ? r.data : ''
  assert.ok(html.includes('swagger-ui'), 'expected Swagger UI page')
  assert.ok(!html.includes('jsdelivr'), 'docs page must not load from a CDN (GH#64)')
  assert.ok(!html.includes('cdn.jsdelivr.net'), 'docs page must not reference cdn.jsdelivr.net (GH#64)')
  assert.ok(html.includes('/docs/swagger-ui/swagger-ui.css'), 'expected vendored swagger-ui.css')
  assert.ok(html.includes('/docs/swagger-ui/swagger-ui-bundle.js'), 'expected vendored swagger-ui-bundle.js')
  assert.ok(html.includes('/docs/swagger-ui/swagger-ui-standalone-preset.js'), 'expected vendored swagger-ui-standalone-preset.js')
  assert.ok(html.includes('/docs/swagger-ui/swagger-ui-init.js'), 'expected vendored swagger-ui-init.js')
  // No inline script: the bootstrap lives in swagger-ui-init.js (same-origin,
  // allowed by CSP script-src 'self'). Inline scripts would need 'unsafe-inline'.
  assert.ok(!html.includes('SwaggerUIBundle({'), 'docs page must not inline the SwaggerUIBundle init (GH#64)')
  assert.ok(!html.includes('SwaggerUIBundle.SwaggerUIStandalonePreset'), 'must not reference missing SwaggerUIBundle.SwaggerUIStandalonePreset')
})

test('vendored swagger-ui-init.js is self-contained and external-call-free (GH#64)', () => {
  const init = readFileSync(new URL('../../public/docs/swagger-ui/swagger-ui-init.js', import.meta.url), 'utf8')
  assert.ok(init.includes('SwaggerUIBundle({'), 'expected SwaggerUIBundle init')
  // Standalone preset global (not SwaggerUIBundle.*, which does not exist)
  assert.ok(init.includes('SwaggerUIStandalonePreset'), 'expected global SwaggerUIStandalonePreset reference')
  assert.ok(!init.includes('SwaggerUIBundle.SwaggerUIStandalonePreset'), 'must not reference missing SwaggerUIBundle.SwaggerUIStandalonePreset')
  // No external validator call / no outbound URLs (air-gapped LAN safe)
  assert.ok(init.includes('validatorUrl: null'), 'expected validatorUrl: null to disable external validation')
  const externalUrls = init.match(/https?:\/\//g) || []
  assert.equal(externalUrls.length, 0, `init must contain no external URLs (found ${externalUrls.length})`)
})

// --- 12. Agent API key last_used_at is throttled (GH#29) ----------------
// authFromApiKey() must NOT write the agent_keys record on every request:
// a polling integration would otherwise cause one SQLite write per poll.
// Rapid successive authenticated requests must not advance last_used_at.
test('agent key last_used_at is throttled on repeated auth-test calls (GH#29)', async () => {
  assert.ok(adminToken, 'expected admin session from earlier bootstrap')

  const created = await api('POST', '/api/agent/keys', {
    token: adminToken,
    body: { name: 'smoke-throttle', scopes: ['entries:read'] },
  })
  assert.equal(created.status, 201, 'agent key create should succeed')
  const rawKey = created.data?.key
  const keyId = created.data?.id
  assert.ok(rawKey, 'expected raw key on creation')

  async function listLastUsed() {
    const r = await api('GET', '/api/agent/keys', { token: adminToken })
    assert.equal(r.status, 200)
    const found = (r.data || []).find((k) => k.id === keyId)
    assert.ok(found, 'created key should appear in key list')
    return found.last_used_at
  }

  // First authenticated request writes the initial timestamp.
  const first = await api('GET', '/api/agent/auth-test', { token: rawKey })
  assert.equal(first.status, 200)
  assert.equal(first.data?.authenticated, true)

  // DB commit is synchronous in PB hooks; read it back.
  const t1 = await listLastUsed()
  assert.ok(t1, 'expected last_used_at after first authenticated request')

  // Rapid follow-up requests must NOT advance the timestamp (throttle).
  const second = await api('GET', '/api/agent/auth-test', { token: rawKey })
  assert.equal(second.status, 200)
  const t2 = await listLastUsed()
  assert.equal(t2, t1, 'last_used_at must not advance on a request within the 60s throttle window')

  const third = await api('GET', '/api/agent/auth-test', { token: rawKey })
  assert.equal(third.status, 200)
  const t3 = await listLastUsed()
  assert.equal(t3, t1, 'last_used_at must not advance (third request within throttle window)')
})

// --- 13. Owner-role user can manage agent keys (GH#23) --------------------
// Every other route family treats `owner` as a superset of `admin`; the agent
// key routes must accept both. The bootstrap first user is 'admin', so promote
// the smoke admin to 'owner' through the live role-change dispatcher
// (POST /api/v1 action=set_role, see pb_hooks/main.pb.js), then verify the four
// admin-gated agent endpoints answer 20x instead of 403.
test('owner role can create/list/revoke agent keys and read audit log (GH#23)', async () => {
  assert.ok(adminToken, 'expected admin session from earlier bootstrap')
  assert.ok(admin?.id, 'expected bootstrap admin record')

  // Promote the smoke admin to owner for the remainder of this test.
  const promoted = await api('POST', '/api/v1', {
    token: adminToken,
    body: { action: 'set_role', user_id: admin.id, role: 'owner' },
  })
  assert.equal(promoted.status, 200, 'owner promotion should succeed')
  assert.equal(promoted.data?.role, 'owner')

  // Re-auth so the session token reflects the owner role.
  const ownerAuth = await auth('admin@smoke.test', 'password123')
  assert.ok(ownerAuth.token, 'expected owner token')
  const ownerToken = ownerAuth.token

  // POST /api/agent/keys — was 403 for owner before GH#23.
  const created = await api('POST', '/api/agent/keys', {
    token: ownerToken,
    body: { name: 'smoke-owner', scopes: ['entries:read'] },
  })
  assert.equal(created.status, 201, 'owner should be able to create an agent key')
  const keyId = created.data?.id
  const rawKey = created.data?.key
  assert.ok(keyId && rawKey, 'expected key id and raw key')

  // GET /api/agent/keys — was 403 for owner before GH#23.
  const list = await api('GET', '/api/agent/keys', { token: ownerToken })
  assert.equal(list.status, 200, 'owner should be able to list agent keys')
  const found = (list.data || []).find((k) => k.id === keyId)
  assert.ok(found, 'created key should appear in owner list')

  // POST /api/agent/keys/{id}/revoke — was 403 for owner before GH#23.
  const revoke = await api('POST', `/api/agent/keys/${keyId}/revoke`, { token: ownerToken })
  assert.equal(revoke.status, 200, 'owner should be able to revoke an agent key')
  assert.equal(revoke.data?.active, false)

  // GET /api/agent/audit-log — was 403 for owner before GH#23.
  const audit = await api('GET', '/api/agent/audit-log', { token: ownerToken })
  assert.equal(audit.status, 200, 'owner should be able to read the agent audit log')

  // Sanity: a regular member is still rejected on the same routes.
  assert.ok(memberToken, 'expected member session from earlier bootstrap')
  const memberDenied = await api('GET', '/api/agent/audit-log', { token: memberToken })
  assert.equal(memberDenied.status, 403, 'plain member must still be denied')
})

// --- 14. GH#21: GET /api/agent/dispatch enforces active/expires_at -------
// The GET dispatch route is the lightweight read alternative to POST read;
// it must reject revoked (active=false) and expired (expires_at in the past)
// agent keys exactly like the POST variant does. Before GH#21 the GET
// handler skipped both checks, so an expired/revoked key kept reading data.
test('agent dispatch GET rejects revoked and expired keys like POST (GH#21)', async () => {
  assert.ok(adminToken, 'expected admin session from earlier bootstrap')

  // 1) A valid key is accepted by GET dispatch (baseline that the route works).
  const valid = await api('POST', '/api/agent/keys', {
    token: adminToken,
    body: { name: 'smoke-gh21-valid', scopes: ['entries:read'] },
  })
  assert.equal(valid.status, 201, 'agent key create should succeed')
  const validKey = valid.data?.key
  const validId = valid.data?.id
  assert.ok(validKey, 'expected raw key on creation')

  const ok = await api('GET', '/api/agent/dispatch', { token: validKey })
  assert.equal(ok.status, 200, 'valid key should be accepted by GET dispatch')

  // 2) An expired key (expires_at in the past) is rejected by GET dispatch.
  const expired = await api('POST', '/api/agent/keys', {
    token: adminToken,
    body: { name: 'smoke-gh21-expired', scopes: ['entries:read'], expires_at: '2000-01-01 00:00:00.000Z' },
  })
  assert.equal(expired.status, 201, 'agent key create should succeed')
  const expiredKey = expired.data?.key
  assert.ok(expiredKey, 'expected raw key on creation')

  const rejected = await api('GET', '/api/agent/dispatch', { token: expiredKey })
  assert.equal(rejected.status, 403, 'expired key must be rejected by GET dispatch')
  assert.match(String(rejected.data?.error || ''), /expired/i, 'expected expired-key error')

  // POST variant rejects the same expired key identically (parity check).
  const rejectedPost = await api('POST', '/api/agent/dispatch', {
    token: expiredKey,
    body: { action: 'read', type: 'task', id: 'does-not-exist' },
  })
  assert.equal(rejectedPost.status, 403, 'expired key must be rejected by POST dispatch too')
  assert.match(String(rejectedPost.data?.error || ''), /expired/i, 'expected expired-key error')

  // 3) A revoked key (active=false) is rejected by GET dispatch.
  // authFromAgentKey() already filters `active = true` in its DB query, so a
  // revoked key fails at the auth layer (401) for BOTH verbs — same as POST.
  const revoke = await api('POST', `/api/agent/keys/${validId}/revoke`, { token: adminToken })
  assert.equal(revoke.status, 200, 'revoke should succeed')

  const revoked = await api('GET', '/api/agent/dispatch', { token: validKey })
  assert.equal(revoked.status, 401, 'revoked key must be rejected by GET dispatch (auth layer)')

  const revokedPost = await api('POST', '/api/agent/dispatch', {
    token: validKey,
    body: { action: 'read', type: 'task', id: 'does-not-exist' },
  })
  assert.equal(revokedPost.status, 401, 'revoked key must be rejected by POST dispatch too (auth layer)')
})

// --- 13. GH#22: agent keys survive a single-admin demotion ---------------
// A family has exactly one admin. That admin mints an agent key, then the
// family's admin role is transferred to a second member (set_role promotes
// the new admin and demotes the old one, per main.pb.js's single-admin
// invariant). The NEW admin must still be able to list and revoke the key
// the FORMER admin created — before the GH#22 fix both routes filtered
// strictly on `user = auth.id`, so the key became permanently invisible and
// un-revocable to every admin the family ever has afterwards.
test('new admin can list and revoke agent keys created by a demoted former admin (GH#22)', async () => {
  // The family owner (promoted in the GH#23 test) is never demoted, so the
  // single-admin hand-over is exercised between two regular
  // admins: the first mints a key, promoting the second demotes the first.
  const former = await registerDisposableMember('gh22-former@smoke.test', 'GH22 Former')
  const successor = await registerDisposableMember('gh22-successor@smoke.test', 'GH22 Successor')
  const ownerToken = (await auth('admin@smoke.test', 'password123')).token
  const toAdmin = await api('POST', '/api/v1', { token: ownerToken, body: { action: 'set_role', user_id: former.user.id, role: 'admin' } })
  assert.equal(toAdmin.status, 200, JSON.stringify(toAdmin.data))
  const formerToken = (await auth('gh22-former@smoke.test', 'password123')).token

  // Former admin mints a key while still admin.
  const created = await api('POST', '/api/agent/keys', {
    token: formerToken,
    body: { name: 'gh22-legacy-key', scopes: ['entries:read'] },
  })
  assert.equal(created.status, 201, 'former admin should be able to create the key')
  const legacyKeyId = created.data?.id
  assert.ok(legacyKeyId, 'expected created key id')

  // Transfer admin: promoting the successor demotes the former admin -- but
  // not the owner.
  const promote = await api('POST', '/api/v1', {
    token: ownerToken,
    body: { action: 'set_role', user_id: successor.user.id, role: 'admin' },
  })
  assert.equal(promote.status, 200, 'admin transfer should succeed')
  assert.equal(promote.data?.role, 'admin')
  const ownerRecord = await api('GET', `/api/collections/users/records/${admin.id}`, { token: ownerToken })
  assert.equal(ownerRecord.data?.role, 'owner', 'the owner keeps the owner role')

  // Former admin lost the admin role and can no longer call admin-only routes.
  const formerAdminList = await api('GET', '/api/agent/keys', { token: formerToken })
  assert.equal(formerAdminList.status, 403, 'demoted former admin must lose admin-only access')

  // New admin must see the legacy key in the family-scoped list.
  const successorToken = (await auth('gh22-successor@smoke.test', 'password123')).token
  const successorList = await api('GET', '/api/agent/keys', { token: successorToken })
  assert.equal(successorList.status, 200)
  const found = (successorList.data || []).find((k) => k.id === legacyKeyId)
  assert.ok(found, 'new admin must see the former admin\'s agent key in the list')

  // New admin must be able to revoke the legacy key.
  const revoke = await api('POST', `/api/agent/keys/${legacyKeyId}/revoke`, { token: successorToken })
  assert.equal(revoke.status, 200, 'new admin must be able to revoke the former admin\'s key')
  assert.equal(revoke.data?.active, false)

  const afterRevoke = await api('GET', '/api/agent/keys', { token: successorToken })
  assert.equal(afterRevoke.status, 200)
  const revoked = (afterRevoke.data || []).find((k) => k.id === legacyKeyId)
  assert.ok(revoked, 'revoked key should still be listed')
  assert.equal(revoked.active, false)
})

// --- The API-token middleware answers once ----------------------------------
// It used to write its 401/403 and let the route continue (c.json() returns
// nothing in the JSVM), so the client got the error followed by the data.
test('custom routes answer exactly once for expired API tokens and session tokens without Bearer', async () => {
  const created = await api('POST', '/api/api-tokens', {
    token: memberToken,
    body: { name: 'smoke-expired', permissions: ['tasks:read'], expires_at: '2000-01-01 00:00:00.000Z' },
  })
  assert.equal(created.status, 201, JSON.stringify(created.data))

  const expired = await fetch(BASE + '/api/bootstrap', { headers: { Authorization: `Bearer ${created.data.token}` } })
  const expiredText = await expired.text()
  assert.equal(expired.status, 401)
  assert.deepEqual(JSON.parse(expiredText), { error: 'API token has expired' }, 'one JSON body, no data after it')

  // PocketBase accepts its session token with or without "Bearer".
  const raw = await fetch(BASE + '/api/bootstrap', { headers: { Authorization: memberToken } })
  const rawText = await raw.text()
  assert.equal(raw.status, 200)
  assert.ok(Array.isArray(JSON.parse(rawText).tasks), 'one JSON body with the boot payload')
})
