/**
 * Two packages, one connection.
 *
 * The channel (`dsh-onebot11-backend`) publishes itself under a well-known
 * symbol. This app reuses that connection instead of asking the user to type the
 * same backend twice — but an explicit config in this package always wins, which
 * is what makes "I switched the backend myself" stick.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { FakeBackend } from 'dsh-onebot11-backend'
import { BotApp } from '../src/app.js'
import { defineFeature } from '../src/features/registry.js'
import '../src/features/index.js'

const LAYER_SYMBOL = Symbol.for('dsh-onebot11.layer')

/** @param {Record<string, any>} [overrides] */
function installSharedLayer(overrides = {}) {
  const calls = []
  const api = {
    source: 'dsh-onebot11-backend',
    running: true,
    status: () => ({ active: 'shared-primary', targets: [{ id: 'shared-primary', adapter: 'napcat', ready: true }] }),
    call: async (action, params) => {
      calls.push({ action, params })
      return { message_id: 1 }
    },
    callRaw: async (action, params) => {
      calls.push({ action, params })
      return { status: 'ok', retcode: 0, data: { message_id: 1 } }
    },
    switchTo: () => undefined,
    ...overrides,
  }
  globalThis[LAYER_SYMBOL] = api
  return { api, calls }
}

function clearSharedLayer() {
  delete globalThis[LAYER_SYMBOL]
}

const onlyFeatures = (on) => {
  const ids = ['persona', 'diagnostics', 'messaging', 'admin', 'group', 'keyword-reply', 'napcat-login', 'like-proxy', 'shared-observer']
  const out = {}
  for (const id of ids) out[id] = { enabled: false }
  for (const [id, value] of Object.entries(on)) out[id] = { enabled: true, ...value }
  return out
}

test('with no backends of its own, the app reuses the channel connection', async (t) => {
  const { calls } = installSharedLayer()
  t.after(clearSharedLayer)

  const app = new BotApp({
    config: { channel: {}, features: onlyFeatures({ 'persona': {} }) },
  })
  t.after(() => app.stop())

  assert.equal(await app.start(), true)
  assert.equal(app.status().channel.source, 'shared')
  assert.equal(app.status().channel.active, 'shared-primary')

  const persona = app.toolDefinitions().find((tool) => tool.name === 'qq_persona')
  assert.ok(persona, 'features must still register in shared mode')
  assert.equal(calls.length, 0, 'persona alone makes no protocol call')
})

test('feature calls go through the shared connection', async (t) => {
  const { calls } = installSharedLayer()
  t.after(clearSharedLayer)

  const app = new BotApp({
    config: { channel: {}, features: onlyFeatures({ messaging: { access: 'everyone' } }) },
  })
  t.after(() => app.stop())

  await app.start()
  const send = app.toolDefinitions().find((tool) => tool.name === 'qq_send_text')
  await send.execute({ text: 'hi', group_id: '1' })
  assert.equal(calls.at(-1).action, 'send_group_msg')
})

test('explicit backends win: the app then owns its connection', async (t) => {
  const { calls } = installSharedLayer()
  t.after(clearSharedLayer)

  const backend = await new FakeBackend().start()
  t.after(() => backend.stop())

  const app = new BotApp({
    config: {
      channel: { backends: [{ id: 'mine', adapter: 'fake', transport: { type: 'ws', url: backend.wsUrl } }], failover: { healthIntervalMs: 0 } },
      features: onlyFeatures({ messaging: { access: 'everyone' } }),
    },
  })
  t.after(() => app.stop())

  assert.equal(await app.start(), true)
  assert.equal(app.status().channel.source, 'own')

  const send = app.toolDefinitions().find((tool) => tool.name === 'qq_send_text')
  await send.execute({ text: 'hi', group_id: '1' })
  assert.equal(calls.length, 0, 'the shared layer must not receive calls when the app owns its connection')
  assert.equal(backend.calls.at(-1).action, 'send_group_msg')
})

test('mode "own" opts out even without explicit backends', async (t) => {
  installSharedLayer()
  t.after(clearSharedLayer)

  const app = new BotApp({ config: { channel: { mode: 'own' }, features: onlyFeatures({}) } })
  t.after(() => app.stop())

  // No backends and no shared use: this must fail loudly rather than silently
  // borrowing a connection the user asked it not to borrow.
  assert.equal(await app.start(), false)
  assert.match(app.error, /至少需要一个后端/)
})

test('a stopped channel is not reused', async (t) => {
  installSharedLayer({ running: false })
  t.after(clearSharedLayer)

  const app = new BotApp({ config: { channel: {}, features: onlyFeatures({}) } })
  t.after(() => app.stop())
  // The layer is published but not running yet: wait for it instead of falling
  // back to an empty pool and reporting a bogus "no backend" error.
  assert.equal(await app.start(), false)
  assert.equal(app.error, null)
  assert.equal(app.status().channel, null)
})

test('inbound events from the shared channel reach enabled features', async (t) => {
  let emit = null
  let unsubscribed = false
  installSharedLayer({
    onEvent: (listener) => {
      emit = listener
      return () => {
        unsubscribed = true
      }
    },
  })
  t.after(clearSharedLayer)

  const seen = []
  defineFeature({
    id: 'shared-observer',
    title: 'Shared observer',
    description: 'test only',
    defaultEnabled: true,
    onEvent(_ctx, event) {
      seen.push(event.raw_message)
    },
  })

  const app = new BotApp({
    config: { channel: {}, features: onlyFeatures({ 'shared-observer': true }) },
  })
  await app.start()
  t.after(() => app.stop())

  assert.equal(app.status().channel.source, 'shared')
  assert.ok(typeof emit === 'function', 'the app must subscribe to the shared channel')

  emit({ post_type: 'message', message_type: 'group', group_id: 1, raw_message: '在吗' })
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.deepEqual(seen, ['在吗'])

  await app.stop()
  assert.equal(unsubscribed, true, 'stopping must release the subscription')
})
