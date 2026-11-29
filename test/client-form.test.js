/**
 * Form rendering: the card must be usable without writing JSON.
 *
 * These tests mount real components and drive the controls the way a person
 * would (expand a feature, type, add a row, save) and then check the payload —
 * which is the only part that survives to the Host.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://127.0.0.1:58992/',
  pretendToBeVisual: true,
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

const registration = { factory: null }
globalThis.window.__ModuleLoader__ = {
  load({ factory }) {
    registration.factory = factory
  },
}

await import('../client.js')

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = await import('react')

const FEATURES = [
  {
    id: 'persona',
    title: '人设与安全底线',
    description: '群聊小助手人设 + 关不掉的安全底线',
    defaultEnabled: true,
    defaultConfig: { persona: '默认人设', botName: '小助手' },
    fields: [
      { key: 'botName', label: '自称', type: 'text' },
      { key: 'persona', label: '人设文本', type: 'textarea', rows: 10 },
    ],
  },
  {
    id: 'admin',
    title: '群管与名片赞',
    description: '点赞、撤回、禁言',
    defaultEnabled: true,
    defaultConfig: { admins: [] },
    fields: [{ key: 'admins', label: '管理员 QQ', type: 'stringList', addLabel: '添加管理员' }],
  },
  {
    id: 'keyword-reply',
    title: '关键词自动回复',
    description: '命中关键词回一句',
    defaultEnabled: false,
    defaultConfig: { rules: [], cooldownSeconds: 30 },
    fields: [
      {
        key: 'rules',
        label: '关键词规则',
        type: 'recordList',
        addLabel: '添加规则',
        itemFields: [
          { key: 'match', label: '命中词', type: 'text' },
          { key: 'reply', label: '回复', type: 'text' },
        ],
      },
      { key: 'cooldownSeconds', label: '冷却（秒）', type: 'number', min: 0 },
    ],
  },
  {
    id: 'napcat-login',
    title: '协议端重登（WebUI）',
    description: '取 WebUI 凭证、刷新二维码',
    defaultEnabled: false,
    defaultConfig: { provider: 'napcat', webuiUrl: '', token: '', qrcodePath: '' },
    fields: [
      {
        key: 'provider',
        label: '协议端',
        type: 'select',
        options: [
          { value: 'napcat', label: 'NapCat（WebUI 默认 6099）' },
          { value: 'llbot', label: 'LLBot / LLOneBot（WebUI 默认 3080）' },
        ],
      },
      { key: 'webuiUrl', label: 'WebUI 地址', type: 'text' },
    ],
  },
]

/** @param {{admins?: string[]}} [overrides] */
function makeHarness(overrides = {}) {
  const config = {
    schemaVersion: 1,
    channel: {},
    features: {
      persona: { enabled: true, persona: '默认人设', botName: '小助手' },
      admin: { enabled: true, admins: overrides.admins ?? [] },
      'keyword-reply': { enabled: false, rules: [], cooldownSeconds: 30 },
      'napcat-login': { enabled: false, provider: 'napcat', webuiUrl: '', token: '', qrcodePath: '' },
    },
  }
  const state = {
    running: true,
    error: null,
    uptimeMs: 1000,
    channel: { source: 'shared', active: 'primary', targets: [] },
    features: FEATURES.map((feature) => ({ ...feature, enabled: feature.id !== 'keyword-reply' })),
    config,
  }
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const payload = String(url).endsWith('/state')
      ? { ok: true, state, features: FEATURES, store: 'X:/config.json' }
      : { ok: true, saved: { mode: 'file', path: 'X:/config.json' }, config, warnings: [], state }
    return { ok: true, status: 200, json: async () => payload }
  }
  return { calls, fetchImpl, config }
}

/** Mount the card in a fresh container that is cleaned up even when a test fails. */
async function mount(t, fetchImpl) {
  globalThis.fetch = fetchImpl
  const plugin = registration.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  const registered = []
  const slots = {
    inject: (_n, cb) => cb(),
    register: (options, component) => {
      registered.push({ options, component })
      return () => undefined
    },
  }
  plugin.apply({ get: (service) => (service === 'slots' ? slots : undefined), slots })
  const section = registered.find((entry) => entry.options.name === 'settings.section')

  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(section.component())
  })
  t.after(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })
  return container
}

function typeInto(element, value) {
  const proto =
    element.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value)
  element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function chooseOption(element, value) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(element, value)
  element.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

async function click(element) {
  assert.ok(element, 'expected a control to click')
  await act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}

const findButton = (container, pattern) =>
  [...container.querySelectorAll('button')].find((button) => pattern.test(button.textContent))

const expandFeature = (container, title) =>
  [...container.querySelectorAll('.oap-feature-toggle')].find((button) => button.textContent.includes(title))

async function save(container) {
  await click(findButton(container, /^保存/))
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

function lastPostedConfig(calls) {
  const post = [...calls].reverse().find((call) => call.url.endsWith('/config') && call.init?.method === 'POST')
  assert.ok(post, 'saving must POST the config')
  return JSON.parse(post.init.body).config
}

test('the persona is an editable text box, not JSON', async (t) => {
  const { calls, fetchImpl } = makeHarness()
  const container = await mount(t, fetchImpl)

  await click(expandFeature(container, '人设与安全底线'))
  const textarea = container.querySelector('textarea.oap-prose')
  assert.ok(textarea, 'a prose textarea must be rendered for the persona')
  assert.equal(textarea.value, '默认人设')

  await act(async () => {
    typeInto(textarea, '你是一只话很少的猫。')
  })
  await save(container)

  const config = lastPostedConfig(calls)
  assert.equal(config.features.persona.persona, '你是一只话很少的猫。')
  assert.equal(config.features.persona.botName, '小助手')
})

test('a list field can add a row and save it', async (t) => {
  const { calls, fetchImpl } = makeHarness()
  const container = await mount(t, fetchImpl)

  await click(expandFeature(container, '群管与名片赞'))
  const article = [...container.querySelectorAll('.oap-feature')].find((node) => node.textContent.includes('群管与名片赞'))
  await click([...article.querySelectorAll('button')].find((button) => /添加管理员/.test(button.textContent)))

  const inputs = [...article.querySelectorAll('.oap-list-row input')]
  assert.equal(inputs.length, 1)
  await act(async () => {
    typeInto(inputs[0], '10001')
  })

  await save(container)
  assert.deepEqual(lastPostedConfig(calls).features.admin.admins, ['10001'])
})

test('removing a list row shrinks the saved list', async (t) => {
  const { calls, fetchImpl } = makeHarness({ admins: ['1', '2'] })
  const container = await mount(t, fetchImpl)

  await click(expandFeature(container, '群管与名片赞'))
  const article = [...container.querySelectorAll('.oap-feature')].find((node) => node.textContent.includes('群管与名片赞'))
  const rows = article.querySelectorAll('.oap-list-row')
  assert.equal(rows.length, 2)
  await click(rows[0].querySelector('button'))

  await save(container)
  assert.deepEqual(lastPostedConfig(calls).features.admin.admins, ['2'])
})

test('a select field renders real options and saves the chosen value', async (t) => {
  const { calls, fetchImpl } = makeHarness()
  const container = await mount(t, fetchImpl)

  await click(expandFeature(container, '协议端重登（WebUI）'))
  const select = container.querySelector('.oap-feature-body select')
  assert.ok(select, 'a select element must be rendered for a select field')
  assert.equal(select.options.length, 2)
  assert.equal(select.value, 'napcat', 'the current value comes from config')

  await act(async () => {
    chooseOption(select, 'llbot')
  })
  await save(container)

  assert.equal(lastPostedConfig(calls).features['napcat-login'].provider, 'llbot')
})

test('a record list renders one row of sub-fields per item', async (t) => {
  const { calls, fetchImpl } = makeHarness()
  const container = await mount(t, fetchImpl)

  await click(expandFeature(container, '关键词自动回复'))
  await click(findButton(container, /添加规则/))

  const record = container.querySelector('.oap-record')
  assert.ok(record, 'a record card is rendered for the new rule')
  const inputs = [...record.querySelectorAll('input')]
  assert.equal(inputs.length, 2, 'match + reply')

  await act(async () => {
    typeInto(inputs[0], '在吗')
    typeInto(inputs[1], '在的')
  })

  const numberInput = container.querySelector('.oap-feature-body input[type="number"]')
  assert.ok(numberInput)
  await act(async () => {
    typeInto(numberInput, '45')
  })

  await save(container)
  const config = lastPostedConfig(calls)
  assert.deepEqual(config.features['keyword-reply'].rules, [{ match: '在吗', reply: '在的' }])
  assert.equal(config.features['keyword-reply'].cooldownSeconds, 45)
})
