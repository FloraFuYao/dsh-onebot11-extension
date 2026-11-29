/**
 * The card is a browser artifact, so it gets mounted for real (jsdom + React)
 * before anyone trusts it in the settings page.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:63315/',
  pretendToBeVisual: true,
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const registration = { id: null, factory: null }
globalThis.window.__ModuleLoader__ = {
  load({ id, factory }) {
    registration.id = id
    registration.factory = factory
  },
}

await import('../client.js')

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = await import('react')

const FEATURES = [
  { id: 'admin', title: '群管与名片赞', description: '名片赞、撤回、禁言', defaultEnabled: true, hasTools: true, hasEvents: false },
  { id: 'like-proxy', title: '名片赞（走外部 HTTP）', description: '后端没有点赞动作时交给反向代理', defaultEnabled: false, hasTools: true, hasEvents: false },
]

const CONFIG = {
  schemaVersion: 1,
  channel: { backends: [{ id: 'primary', adapter: 'napcat', transport: { type: 'ws', url: 'ws://127.0.0.1:3001' } }] },
  features: { admin: { enabled: true, admins: ['1'] }, 'like-proxy': { enabled: false, endpoint: '' } },
}

const STATE = {
  running: true,
  error: null,
  uptimeMs: 60_000,
  channel: { active: 'primary', targets: [{ id: 'primary', adapter: 'napcat', ready: true, healthy: true, failures: 0, lastError: null }] },
  features: FEATURES.map((feature) => ({ ...feature, enabled: feature.id === 'admin' })),
  config: CONFIG,
}

function makeFetch() {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const payload = String(url).endsWith('/state')
      ? { ok: true, state: STATE, features: FEATURES, store: 'X:/config.json' }
      : { ok: true, saved: { mode: 'file', path: 'X:/config.json' }, config: CONFIG, warnings: [], state: STATE }
    return { ok: true, status: 200, json: async () => payload }
  }
  return { calls, fetchImpl }
}

function boot() {
  const plugin = registration.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  const registered = []
  const slots = {
    inject(_name, callback) {
      callback()
    },
    register(options, component) {
      registered.push({ options, component })
      return () => undefined
    },
  }
  plugin.apply({ get: (service) => (service === 'slots' ? slots : undefined), slots })
  const section = registered.find((entry) => entry.options.name === 'settings.section')
  assert.ok(section, 'the settings section must be registered')
  assert.equal(section.options.id, 'onebot11-extension')
  return section.component()
}

test('the card mounts and lists features with their switches', async (t) => {
  assert.equal(registration.id, 'dsh-onebot11-extension')
  globalThis.fetch = makeFetch().fetchImpl

  const container = document.getElementById('root')
  const root = createRoot(container)
  await act(async () => {
    root.render(boot())
  })

  assert.match(container.textContent, /OneBot 11 扩展/)
  assert.match(container.textContent, /群管与名片赞/)
  assert.match(container.textContent, /名片赞（走外部 HTTP）/)
  assert.match(container.textContent, /运行中/)
  assert.equal(container.querySelectorAll('.oap-feature').length, 2)
  const switches = container.querySelectorAll('[role="switch"]')
  assert.ok(switches.length >= 2, 'each feature has a switch')
  assert.equal(switches[0].getAttribute('aria-checked'), 'true')

  await act(async () => {
    root.unmount()
  })
  t.diagnostic('card mounts with feature list')
})

test('an untouched switch shows the feature default, and a dead tool registry says so', async (t) => {
  // Regression: the form read only the saved draft, so a default-true switch
  // rendered "off" — the page disagreed with what the bot was doing, and the
  // first click silently turned it on instead of off.
  const chatFeature = {
    id: 'chat',
    title: '会话路由',
    description: '消息进来接成会话',
    defaultEnabled: false,
    defaultAccess: 'admin',
    group: '会话',
    hasTools: false,
    hasEvents: true,
    defaultConfig: { privateReply: true, groupKeyword: false },
    fields: [
      { key: 'privateReply', label: '私聊一律回复', type: 'boolean', hint: '私聊不看名字' },
      { key: 'groupKeyword', label: '群关键词', type: 'boolean', hint: '只对群生效' },
    ],
  }
  const state = {
    ...STATE,
    features: [{ ...chatFeature, enabled: true }],
    tools: { registered: 0, names: [], error: '载入 dsh-tools 失败' },
  }
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      state,
      features: [chatFeature],
      store: 'X:/config.json',
    }),
  })

  const container = document.getElementById('root')
  const root = createRoot(container)
  await act(async () => {
    root.render(boot())
  })

  assert.match(container.textContent, /工具没有注册上/)
  assert.match(container.textContent, /已注册工具/)
  assert.match(container.textContent, /0 个/)

  const head = container.querySelector('.oap-feature-toggle')
  await act(async () => {
    head.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })

  const switches = [...container.querySelectorAll('[role="switch"]')]
  assert.ok(switches.length >= 3, '功能开关 + 两个字段开关')
  // [0] 是功能总开关，[1] 是 privateReply（默认 true），[2] 是 groupKeyword（默认 false）
  assert.equal(switches[1].getAttribute('aria-checked'), 'true', '默认开着的字段必须显示成开')
  assert.equal(switches[2].getAttribute('aria-checked'), 'false')

  await act(async () => {
    root.unmount()
  })
  t.diagnostic('default values reach the form; tool failure is visible')
})

test('toggling a feature changes the draft and saving posts it', async (t) => {
  const { calls, fetchImpl } = makeFetch()
  globalThis.fetch = fetchImpl

  const container = document.getElementById('root')
  const root = createRoot(container)
  await act(async () => {
    root.render(boot())
  })

  const secondSwitch = container.querySelectorAll('[role="switch"]')[1]
  await act(async () => {
    secondSwitch.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  assert.match(container.textContent, /有未保存的修改/)

  const saveButton = [...container.querySelectorAll('button')].find((button) => /保存/.test(button.textContent))
  assert.ok(saveButton)
  await act(async () => {
    saveButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  const post = calls.find((call) => call.url.endsWith('/config') && call.init?.method === 'POST')
  assert.ok(post, 'saving must POST the config')
  const body = JSON.parse(post.init.body)
  assert.equal(body.config.features['like-proxy'].enabled, true)
  assert.equal(body.config.features.admin.enabled, true)
  assert.equal(body.config.features.admin.admins[0], '1')

  await act(async () => {
    root.unmount()
  })
  t.diagnostic('switch change reached the save payload')
})
