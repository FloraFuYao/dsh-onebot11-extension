/**
 * End-to-end against the channel's fake backend: the app drives real OneBot 11
 * actions, enforces the app-level admin list, and exposes only enabled features.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { FakeBackend } from 'dsh-onebot11-backend'
import { BotApp } from '../src/app.js'
import { defineFeature, listFeatures } from '../src/features/registry.js'
import '../src/features/index.js'

/** @param {string} wsUrl @param {string} [adapter] */
function channelConfig(wsUrl, adapter = 'fake') {
  return {
    backends: [{ id: 'only', adapter, transport: { type: 'ws', url: wsUrl } }],
    failover: { healthIntervalMs: 0 },
  }
}

/**
 * Only the listed features on. Everything else is explicitly off so a test never
 * asserts against a default-on feature it did not ask for.
 * @param {Record<string, boolean|Record<string, any>>} on
 */
function onlyFeatures(on) {
  const ids = ['persona', 'chat', 'diagnostics', 'messaging', 'admin', 'group', 'keyword-reply', 'napcat-login', 'like-proxy', 'test-observer']
  /** @type {Record<string, any>} */
  const out = {}
  for (const id of ids) out[id] = { enabled: false }
  for (const [id, value] of Object.entries(on)) {
    out[id] = value === true ? { enabled: true } : { enabled: true, ...value }
  }
  return out
}

const withAdmins = (admins = ['10001']) => admins

test('an enabled feature exposes its tools and calls the channel', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      // The napcat preset proves the canonical → wire translation happens in the
      // channel, not in the feature.
      channel: channelConfig(backend.wsUrl, 'napcat'),
      admins: withAdmins(),
      features: onlyFeatures({ admin: true }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  assert.equal(await app.start(), true)
  const tools = app.toolDefinitions()
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['qq_like', 'qq_poke', 'qq_recall'])

  const like = tools.find((tool) => tool.name === 'qq_like')
  const result = await like.execute({ user_id: '42', times: 3, actor: '10001' })
  assert.equal(result.success, true)
  assert.equal(result.times, 3)
  const call = backend.calls.at(-1)
  assert.equal(call.action, 'send_like')
  assert.equal(call.params.user_id, '42')
})

test('an admin-only feature refuses a stranger before the backend is touched', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: withAdmins(),
      features: onlyFeatures({ admin: true }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  const before = backend.calls.length
  const like = app.toolDefinitions().find((tool) => tool.name === 'qq_like')
  const result = await like.execute({ user_id: '42', actor: '99999' })
  assert.equal(result.success, false)
  assert.match(result.error, /不可以/)
  assert.equal(backend.calls.length, before, 'the call must not be sent')
})

test('switching a feature to everyone drops the admin requirement', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: [],
      features: onlyFeatures({ messaging: { access: 'everyone' } }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  const send = app.toolDefinitions().find((tool) => tool.name === 'qq_send_text')
  const result = await send.execute({ text: 'hi', group_id: '1' })
  assert.equal(result.success, true)
  assert.equal(backend.calls.at(-1).action, 'send_group_msg')
})

test('a disabled feature registers nothing', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: { channel: channelConfig(backend.wsUrl), admins: [], features: onlyFeatures({}) },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  assert.deepEqual(app.toolDefinitions(), [])
  assert.equal(app.status().features.find((feature) => feature.id === 'admin').enabled, false)
})

test('an unsupported action surfaces as an error, not a fake success', async (t) => {
  // This backend only knows the baseline, so ext.like_user maps to send_like and
  // the backend answers 1404 → the channel reports UnsupportedActionError.
  const backend = await new FakeBackend({ supportedActions: ['get_login_info', 'get_status'] }).start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: ['1'],
      features: onlyFeatures({ admin: true }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  const like = app.toolDefinitions().find((tool) => tool.name === 'qq_like')
  await assert.rejects(() => like.execute({ user_id: '42', actor: '1' }), /not supported|不支持/i)
})

test('events reach features that subscribe, and only those', async (t) => {
  const seen = []
  defineFeature({
    id: 'test-observer',
    title: 'Observer',
    description: 'test only',
    defaultEnabled: true,
    onEvent(_ctx, event) {
      seen.push(event.raw_message ?? event.post_type)
    },
  })

  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: [],
      features: onlyFeatures({ 'test-observer': true }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  backend.emitEvent({ post_type: 'message', message_type: 'group', group_id: 1, raw_message: 'hello' })
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.deepEqual(seen, ['hello'])
  assert.ok(listFeatures().some((feature) => feature.id === 'test-observer'))
})

test('the HTTP-backed example feature reports honestly when unconfigured', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: ['1'],
      features: onlyFeatures({ 'like-proxy': { endpoint: '' } }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  const tool = app.toolDefinitions().find((definition) => definition.name === 'qq_like_via_proxy')
  await assert.rejects(() => tool.execute({ user_id: '42', actor: '1' }), /endpoint/)
})

test('the HTTP-backed example feature posts to the configured service', async (t) => {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      requests.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8')), auth: req.headers.authorization })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ liked: true }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const backend = await new FakeBackend().start()
  const app = new BotApp({
    config: {
      channel: channelConfig(backend.wsUrl),
      admins: ['1'],
      features: onlyFeatures({
        'like-proxy': { endpoint: `http://127.0.0.1:${port}/like`, token: 'secret' },
      }),
    },
  })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })

  await app.start()
  const tool = app.toolDefinitions().find((definition) => definition.name === 'qq_like_via_proxy')
  const result = await tool.execute({ user_id: '42', times: 2, actor: '1' })
  assert.equal(result.success, true)
  assert.deepEqual(requests[0].body, { qq: '42', times: 2 })
  assert.equal(requests[0].auth, 'Bearer secret')
})

test('unknown feature ids in config are reported, not swallowed', () => {
  const normalized = BotApp.normalize({ channel: channelConfig('ws://127.0.0.1:1'), features: { 'typo-feature': true } })
  assert.ok(normalized.warnings.some((warning) => /未知的功能 id/.test(warning)))
})

test('shared mode means an empty channel block is expected, not an error to save', () => {
  // Regression: the settings route used to reject every save in shared mode
  // because an empty `backends` list is a channel-shape error — and shared mode
  // is exactly the case where that block is supposed to be empty.
  assert.equal(BotApp.ownsChannel({}), false)
  assert.equal(BotApp.ownsChannel({ channel: { backends: [] } }), false)
  assert.equal(BotApp.ownsChannel({ channel: { mode: 'shared' } }), false)
  assert.equal(BotApp.ownsChannel({ channel: { backends: [{ id: 'a', adapter: 'generic' }] } }), true)
  assert.equal(BotApp.ownsChannel({ channel: { mode: 'own' } }), true)

  const sharedSave = BotApp.normalize({ channel: { backends: [] }, features: { persona: { enabled: true } } })
  // The channel package accepts "no backends + discovery" now, so a shared-mode
  // save is not a channel error. Owning the connection still needs a list —
  // BotApp refuses that itself, because it never runs discovery.
  assert.equal(sharedSave.channelErrors.length, 0)
  assert.equal(BotApp.ownsChannel({ channel: { backends: [] } }), false)
})
