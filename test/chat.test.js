/**
 * 会话路由的两半都要测：
 *
 *   1. 纯判断（该不该理、标题、拆句）——不需要宿主，几条断言就能说清；
 *   2. 真跑一遍（FakeBackend + 假宿主）——消息进来后到底建了什么会话、
 *      挂了什么工具、工具发出去的是什么。这一段绝不连真 QQ。
 */

// 测试会走真实的事件处理路径，也就会写到线上的 chat-diag.jsonl 里（同一个 DSH_HOME）。
// 加上这道开关再 import 模块，假账号就不会污染真正的排障日志。
process.env.DSH_ONEBOT11_CHAT_DIAG = '0'

import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { join } from 'node:path'
import { FakeBackend } from 'dsh-onebot11-backend'
import { BotApp } from '../src/app.js'
import { builtinFeatures } from '../src/features/index.js'
import {
  buildPrompt,
  calledByName,
  decideReply,
  isAtMe,
  keywordHit,
  namesOf,
  peerOf,
  segmentsToText,
  sendToPeer,
  splitText,
  titleOf,
  workspaceDir,
} from '../src/features/chat.js'
import { buildPersonaBlock } from '../src/persona.js'

/** @param {string} wsUrl */
const channel = (wsUrl) => ({
  backends: [{ id: 'only', adapter: 'fake', transport: { type: 'ws', url: wsUrl } }],
  failover: { healthIntervalMs: 0 },
})

/** 只开指定的功能，其余显式关掉。 */
function switches(on) {
  const out = {}
  for (const feature of builtinFeatures) out[feature.id] = { enabled: false }
  for (const [id, value] of Object.entries(on)) {
    out[id] = value === true ? { enabled: true } : { enabled: true, ...value }
  }
  return out
}

/**
 * 假宿主：只实现聊天真正用到的四个服务，外加一个会记账的 agent。
 * 它不装作是 DSH —— 缺哪个服务，聊天就该自己说清楚缺哪个。
 */
function fakeHost(options = {}) {
  const record = { resumed: [], created: [], followups: [], sections: [], tools: [], titles: [], workspaces: [], restricts: [] }
  const agents = []
  const globalTools = options.globalTools ?? [{ name: 'qq_kick' }, { name: 'read_file' }, { name: 'qq_send_text' }]
  const makeAgentContext = () => ({
    systemPrompt: {
      getSectionOrder: () => 0,
      section: (section) => record.sections.push(section),
    },
    tools: {
      definitions: () => globalTools,
      restrict: (filter) => record.restricts.push(filter),
      register: (definition) => {
        record.tools.push(definition)
        return () => {}
      },
    },
  })
  const makeAgent = (sessionId) => {
    const agent = { session: { id: sessionId } }
    agent.followup = (message) => record.followups.push({ sessionId, message })
    agents.push(agent)
    return agent
  }
  const host = {
    record,
    get(service) {
      if (service === 'agents') {
        return {
          async resume(request) {
            record.resumed.push(request.resumeSessionId)
            if (options.resumeThrows !== false) throw new Error(`没有存过 ${request.resumeSessionId}`)
            await request.setup?.(makeAgentContext())
            return { agent: makeAgent(request.resumeSessionId), dispose: async () => {} }
          },
          async create(request) {
            record.created.push(request.sessionId)
            if (typeof options.onCreate === 'function') options.onCreate(request)
            await request.setup?.(makeAgentContext())
            return { agent: makeAgent(request.sessionId), dispose: async () => {} }
          },
        }
      }
      if (service === 'sessionTitle') {
        return { rename: (session, title) => record.titles.push({ id: session.id, title }) }
      }
      if (service === 'workspaceRegistry') {
        return {
          // 归档的同名会话会让宿主在每一步前 reject（turn/end blocked），
          // 所以这一项必须能被测试替身表达出来。
          archivedSessionIds: options.archived ?? [],
          async create(path, title) {
            record.workspaces.push({ path, title })
            return { attachSession: async (sessionId) => record.workspaces.push({ attached: sessionId }) }
          },
        }
      }
      if (service === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'e' }) }
      }
      if (service === 'attachments') return options.attachments
      return undefined
    },
  }
  return host
}

async function boot(t, features, hostOptions = {}) {
  const backend = await new FakeBackend().start()
  const host = fakeHost(hostOptions)
  const app = new BotApp({ config: { channel: channel(backend.wsUrl), admins: [], features }, dsh: host })
  // 宿主工厂由 bundle 入口加载；测试里给同形状的替身，断言仍在同一条代码路径上。
  app.hostApi = {
    defineTool: (definition) => definition,
    createUserMessage: (input) => ({ ...input, id: 'm1', role: 'user' }),
  }
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })
  await app.start()
  return { backend, app, host }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

const groupEvent = (overrides = {}) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: 100,
  user_id: 42,
  self_id: 1,
  message_id: 900,
  sender: { card: '小明', nickname: 'ming' },
  message: [{ type: 'text', data: { text: '在吗' } }],
  ...overrides,
})

const privateEvent = (overrides = {}) => ({
  post_type: 'message',
  message_type: 'private',
  user_id: 42,
  self_id: 1,
  message_id: 901,
  sender: { nickname: '小明' },
  message: [{ type: 'text', data: { text: '在吗' } }],
  ...overrides,
})

// ---------------------------------------------------------------- 纯判断

test('消息段拼成人话：@、图片、引用各归各位', () => {
  assert.equal(
    segmentsToText([
      { type: 'reply', data: { id: '1' } },
      { type: 'at', data: { qq: '1', name: '小助手' } },
      { type: 'text', data: { text: ' 你看这个 ' } },
      { type: 'image', data: { file: 'x.png' } },
    ]),
    '@小助手 你看这个 [图片]',
  )
  assert.equal(segmentsToText('纯字符串'), '纯字符串')
  assert.equal(segmentsToText(undefined), '')
})

test('消息模板可配：抬头带群/私聊、时间、消息 id 与发送者', () => {
  const event = { time: 1795244963, message_id: 225814431, user_id: 100001 }
  const priv = { kind: 'private', targetId: '100001' }
  const out = buildPrompt({ text: '在吗', sender: '测试用户', event, peer: priv })
  assert.match(out, /\[QQ私聊\] \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[消息ID: 225814431\]/)
  assert.match(out, /发送者: 测试用户 \(QQ: 100001\)/)
  assert.match(out, /\n\n在吗\n\n【收尾】/), '正文空一行接抬头，收尾提示跟在最后'

  const group = buildPrompt({ text: 'hi', sender: '小明', event, peer: { kind: 'group', targetId: '200001' } })
  assert.match(group, /\[QQ群聊: 200001\]/)
  assert.match(group, /\(QQ: 100001\) \[消息ID: 225814431\]/)

  // 自定义模板：只认占位符，别的原样保留
  const custom = buildPrompt({ text: 'hi', sender: 'x', event, peer: priv, template: '{sender}|{userId}|{text}', directive: '' })
  assert.equal(custom, 'x|100001|hi')

  // 默认收尾哨兵：回完 [完成]、不回 [结束]，省输出 token；传空就完全不追加
  const withDirective = buildPrompt({ text: 'hi', sender: 'x', event, peer: priv })
  assert.match(withDirective, /\[完成\]/)
  assert.match(withDirective, /\[结束\]/)
  assert.equal(buildPrompt({ text: 'hi', sender: 'x', event, peer: priv, directive: '' }).includes('收尾'), false)
})

test('人设与行为规则分开拼，安全底线永远在最后', () => {
  const block = buildPersonaBlock({ persona: '你是测试人设。', behavior: '纯文本排版，不用 markdown。' })
  assert.ok(block.startsWith('你是测试人设。'))
  assert.match(block, /【行为规则】\n纯文本排版，不用 markdown。/)
  assert.ok(block.includes('安全底线'), '安全底线不能被漏掉')
  assert.ok(block.lastIndexOf('安全底线') > block.indexOf('【行为规则】'), '底线排在规则之后')

  // 没写行为规则时不留空段
  const bare = buildPersonaBlock({ persona: '你是测试人设。' })
  assert.equal(bare.includes('【行为规则】'), false)
})
test('@ 只看是不是本人，@全体 不算叫我', () => {
  assert.equal(isAtMe([{ type: 'at', data: { qq: '1' } }], '1'), true)
  assert.equal(isAtMe([{ type: 'at', data: { qq: 1 } }], '1'), true)
  assert.equal(isAtMe([{ type: 'at', data: { qq: '2' } }], '1'), false)
  assert.equal(isAtMe([{ type: 'at', data: { qq: 'all' } }], '1'), false)
})

test('四个开关各自生效，缺省全按“理”算', () => {
  const base = { isGroup: true, atMe: false, named: false, keyword: false, config: {} }
  assert.equal(decideReply({ ...base, atMe: true }), true)
  assert.equal(decideReply({ ...base, named: true }), true)
  assert.equal(decideReply({ ...base }), false)

  assert.equal(decideReply({ ...base, atMe: true, config: { groupAt: false } }), false)
  assert.equal(decideReply({ ...base, named: true, config: { groupName: false } }), false)
  assert.equal(decideReply({ ...base, keyword: true, config: { groupKeyword: false } }), false)
  assert.equal(decideReply({ ...base, keyword: true, config: { groupKeyword: true } }), true)

  // 私聊：默认回，关掉就不回（除非叫名字，但那是群里的规则）
  assert.equal(decideReply({ isGroup: false, atMe: false, named: false, keyword: false, config: {} }), true)
  assert.equal(
    decideReply({ isGroup: false, atMe: false, named: false, keyword: false, config: { privateReply: false } }),
    false,
  )
})

test('名字来自人设的自称加别名，一个字的名字不算', () => {
  const ctx = { config: { aliases: ['雅小姐', '雅', '  ', '课长'] }, featureConfig: () => ({ botName: '小助手' }) }
  const names = namesOf(ctx)
  assert.deepEqual(names, ['小助手', '雅小姐', '课长'])

  assert.equal(calledByName('小助手在吗', names), true)
  assert.equal(calledByName('课长看看', names), true)
  assert.equal(calledByName('这谁啊', names), false)
  assert.equal(calledByName('雅呢', names), false, '单字名字不参与匹配，太容易误触')

  assert.equal(keywordHit('帮我看看', ['帮我', '随便']), true)
  assert.equal(keywordHit('帮我看看', []), false)
})

test('peer 与标题：私聊带昵称和 QQ，群聊带群名和群号', () => {
  const peer = peerOf(privateEvent())
  assert.equal(peer.key, 'user:42')
  assert.equal(peer.sessionId, 'qq-user-42')
  assert.equal(peer.kind, 'private')
  assert.equal(titleOf(privateEvent(), peer), '私聊 · 小明 · 42')

  const group = peerOf(groupEvent())
  assert.equal(group.sessionId, 'qq-group-100')
  assert.equal(titleOf(groupEvent({ group_name: '夜之城' }), group), '群聊 · 夜之城 · 100')
  assert.equal(titleOf(groupEvent(), group), '群聊 · 100')
})

test('长回复按标点拆开，最多五条', () => {
  assert.deepEqual(splitText('短', 100), ['短'])
  const parts = splitText(`${'一二三四五六七八九十'.repeat(10)}。`, 40)
  assert.ok(parts.length > 1)
  assert.ok(parts.every((part) => part.length <= 40))
  assert.equal(parts.join(''), '一二三四五六七八九十'.repeat(10) + '。')

  const flood = splitText('字'.repeat(5000), 100)
  assert.equal(flood.length, 5)
  assert.ok(flood.at(-1).endsWith('…'))
})

test('没接的话会带进下一轮，然后清空', () => {
  // 没给模板时用内置的私聊模板（带群/私聊抬头、时间、消息 id 与发送者）
  const fallback = buildPrompt({ text: '在吗', sender: '小明', history: [], peer: { kind: 'private', targetId: '42' } })
  assert.match(fallback, /\[QQ私聊\]/)
  assert.match(fallback, /\n\n在吗\n\n【收尾】/)
  const withHistory = buildPrompt({ text: '帮我看看', sender: '小明', history: ['小红：这谁啊'] })
  assert.ok(withHistory.includes('小红：这谁啊'))
  assert.ok(withHistory.includes('不是给你的指令'), '上下文块要说清它只是聊天记录')
  assert.ok(withHistory.indexOf('小红：这谁啊') < withHistory.indexOf('帮我看看'))
})

test('工作目录默认落在 DSH_HOME 下，配置能覆盖', () => {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = join('fake-home')
  try {
    assert.equal(workspaceDir({ config: {} }), join('fake-home', 'onebot11-qq', 'workspace'))
    assert.equal(workspaceDir({ config: { workspace: join('my-bot') } }), join('my-bot'))
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

// ---------------------------------------------------------------- 真跑一遍

test('群里 @ 一下：建会话、钉标题、挂工具、消息进会话', async (t) => {
  const { backend, app, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  backend.emitEvent(
    groupEvent({
      message: [
        { type: 'at', data: { qq: '1', name: '小助手' } },
        { type: 'text', data: { text: ' 帮我看看报错' } },
      ],
    }),
  )
  await settle()

  assert.deepEqual(host.record.created, ['qq-group-100'])
  assert.deepEqual(host.record.resumed, ['qq-group-100'], '先恢复，恢复不到才建')
  assert.equal(host.record.followups.length, 1)
  const followup = host.record.followups[0]
  assert.equal(followup.sessionId, 'qq-group-100')
  const prompt = followup.message.content.map((block) => block.text).join('')
  assert.match(prompt, /小明/)
  assert.match(prompt, /帮我看看报错/)

  // 标题钉住，工作区登记上
  assert.deepEqual(host.record.titles, [{ id: 'qq-group-100', title: '群聊 · 100' }])
  assert.equal(host.record.workspaces[0].title, 'QQ')
  assert.equal(host.record.workspaces[1].attached, 'qq-group-100')

  // 人设段带上安全底线；两个工具挂在这个 agent 的作用域里
  const section = host.record.sections.at(-1)
  assert.equal(section.name, 'onebot11:chat')
  assert.match(section.text, /绝不透露任何令牌/)
  assert.match(section.text, /群号 100/)
  assert.deepEqual(
    host.record.tools.map((tool) => tool.name),
    ['qq_send_text', 'qq_reply'],
  )
  assert.ok(app.toolDefinitions().every((tool) => tool.name !== 'qq_send_text' || tool.featureId !== 'chat'))
})

test('群里没叫它就只记着，不建会话', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  backend.emitEvent(groupEvent())
  await settle()
  assert.equal(host.record.created.length, 0)
  assert.equal(host.record.followups.length, 0)
})

test('私聊默认就回；关掉私聊开关就不回', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  backend.emitEvent(privateEvent())
  await settle()
  assert.deepEqual(host.record.created, ['qq-user-42'])

  const off = await boot(t, switches({ chat: { cooldownSeconds: 0, privateReply: false } }))
  off.backend.emitEvent(privateEvent())
  await settle()
  assert.equal(off.host.record.created.length, 0)
})

test('基会话被归档时不复用，换一个带后缀的会话接话', async (t) => {
  // 回归：第三方桥接用过同名 id，那份会话一旦被归档，DSH 会在每一步前 reject，
  // 表现为「消息进来了、turn 也开了、几毫秒后 blocked」，从外面看就是不理人。
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }), {
    archived: ['qq-user-42'],
  })
  backend.emitEvent(privateEvent())
  await settle()
  assert.equal(host.record.resumed.includes('qq-user-42'), false, '归档的会话不该按基 id 恢复')
  assert.deepEqual(host.record.created, ['qq-user-42-001'])
  assert.equal(host.record.followups.length, 1)
  assert.equal(host.record.titles.at(-1).title, '001 · 私聊 · 小明 · 42', '序号要进标题，侧栏才分得清')
})

test('冷却期内不重复接话，插进来的话留成上下文', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 60, historyLimit: 5 } }))
  const at = (text, id) =>
    groupEvent({
      message_id: id,
      message: [
        { type: 'at', data: { qq: '1' } },
        { type: 'text', data: { text } },
      ],
    })

  backend.emitEvent(at('第一句', 1))
  await settle()
  backend.emitEvent(at('第二句', 2))
  await settle()
  assert.equal(host.record.followups.length, 1, '冷却期内不再开新回合')

  // 群里插一句没叫它的：不进会话，但要留成上下文
  backend.emitEvent(groupEvent({ message_id: 3, message: [{ type: 'text', data: { text: '刚才说到哪了' } }] }))
  await settle()
  assert.equal(host.record.followups.length, 1)

  // 冷却 0 的另一套配置验证"留的上下文真的会被带进去"
  const fresh = await boot(t, switches({ chat: { cooldownSeconds: 0, historyLimit: 5 } }))
  fresh.backend.emitEvent(groupEvent({ message_id: 11, message: [{ type: 'text', data: { text: '刚才说到哪了' } }] }))
  await settle()
  fresh.backend.emitEvent(
    groupEvent({
      message_id: 12,
      message: [
        { type: 'at', data: { qq: '1' } },
        { type: 'text', data: { text: '接着说' } },
      ],
    }),
  )
  await settle()
  assert.equal(fresh.host.record.followups.length, 1)
  const prompt = fresh.host.record.followups[0].message.content.map((block) => block.text).join('')
  assert.match(prompt, /刚才说到哪了/)
  assert.match(prompt, /接着说/)
})

test('挂上的工具真能发出去，长文按上限拆条', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0, maxReplyChars: 20 } }))
  backend.emitEvent(
    groupEvent({
      message: [
        { type: 'at', data: { qq: '1' } },
        { type: 'text', data: { text: '说点长的' } },
      ],
    }),
  )
  await settle()

  const say = host.record.tools.find((tool) => tool.name === 'qq_send_text')
  assert.ok(say, 'qq_send_text 应该挂在这个 agent 上')
  const result = await say.execute({ text: '这是一段需要拆开的很长的回复内容，足够超过二十个字了。' })
  assert.ok(result.sent > 1)

  const sent = backend.calls.filter((call) => call.action === 'send_group_msg')
  assert.equal(sent.length, result.sent)
  assert.equal(sent[0].params.group_id, '100')
  assert.equal(sent[0].params.message[0].type, 'text')

  const reply = host.record.tools.find((tool) => tool.name === 'qq_reply')
  await reply.execute({ text: '收到' })
  const quoted = backend.calls.at(-1)
  assert.equal(quoted.params.message[0].type, 'reply')
  assert.equal(quoted.params.message[0].data.id, '900')
})

test('空气不发送：空内容直接报错，不假装发过', async (t) => {
  const { backend } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  const peer = peerOf(groupEvent())
  const ctx = {
    config: { maxReplyChars: 100 },
    state: new Map(),
    call: async () => backend.calls.push({ action: 'send_group_msg', params: {} }),
  }
  await assert.rejects(() => sendToPeer(ctx, peer, '   '), /内容为空/)
  assert.equal(backend.calls.length, 0)
})

test('宿主没有 agents 服务时说清楚，不静默吞掉', async (t) => {
  const backend = await new FakeBackend().start()
  const app = new BotApp({ config: { channel: channel(backend.wsUrl), admins: [], features: switches({ chat: {} }) }, dsh: null })
  app.hostApi = { defineTool: (definition) => definition, createUserMessage: (input) => ({ ...input, id: 'm' }) }
  const warnings = []
  app.logger.warn = (message) => warnings.push(String(message))
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })
  await app.start()
  backend.emitEvent(privateEvent())
  await settle()
  assert.ok(warnings.some((line) => line.includes('agents')), `应该提示缺服务，实际：${warnings.join(' | ')}`)
})

// ---------------------------------------------------------------- 图片 / 群范围 / 去重

/** 只要求文件头能被认出来：测试只关心"有没有真把图交上去"。 */
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

async function servePng(t) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG_BYTES.length) })
    res.end(PNG_BYTES)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}/a.png`
}

test('图片会真的交进会话，不是一句“[图片]”', async (t) => {
  const url = await servePng(t)
  const saved = []
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }), {
    attachments: {
      saveImages: async (inputs) => {
        saved.push(...inputs)
        return inputs.map((input, index) => ({ id: `att-${index}`, mediaType: input.mediaType }))
      },
    },
  })
  backend.emitEvent(
    groupEvent({
      message: [
        { type: 'at', data: { qq: '1' } },
        { type: 'image', data: { url, summary: '截图' } },
      ],
    }),
  )
  await settle()

  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')
  const content = host.record.followups[0].message.content
  assert.equal(content[0].type, 'text')
  assert.equal(content[1].type, 'image')
  assert.equal(content[1].attachment.id, 'att-0')
  assert.ok(!content[0].text.includes('[图片]'), '图片能读进来看，就别再塞占位符')
})

test('图片拿不到时给一句人话，不要变成空白消息', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }), {})
  backend.emitEvent(
    groupEvent({
      message: [
        { type: 'at', data: { qq: '1' } },
        { type: 'image', data: { file: 'abc.image', url: '' } },
      ],
    }),
  )
  await settle()
  const text = host.record.followups[0].message.content[0].text
  assert.match(text, /只发了一张图片|读不到内容/)
})

test('群白名单/黑名单：黑名单优先，白名单非空时只认白名单', async (t) => {
  const at = groupEvent({ message: [{ type: 'at', data: { qq: '1' } }, { type: 'text', data: { text: '在吗' } }] })

  const denied = await boot(t, switches({ chat: { cooldownSeconds: 0, groupsDeny: ['100'] } }))
  denied.backend.emitEvent(at)
  await settle()
  assert.equal(denied.host.record.followups.length, 0, '黑名单里的群一条都不回')

  const notListed = await boot(t, switches({ chat: { cooldownSeconds: 0, groupsAllow: ['999'] } }))
  notListed.backend.emitEvent(at)
  await settle()
  assert.equal(notListed.host.record.followups.length, 0, '白名单不含这个群就不理')

  const listed = await boot(t, switches({ chat: { cooldownSeconds: 0, groupsAllow: ['100'] } }))
  listed.backend.emitEvent(at)
  await settle()
  assert.equal(listed.host.record.followups.length, 1)

  const both = await boot(t, switches({ chat: { cooldownSeconds: 0, groupsAllow: ['100'], groupsDeny: ['100'] } }))
  both.backend.emitEvent(at)
  await settle()
  assert.equal(both.host.record.followups.length, 0, '同时在两个表里时黑名单赢')
})

test('同一条消息重放两次只回一次', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  const event = privateEvent({ message_id: 777 })
  backend.emitEvent(event)
  await settle()
  backend.emitEvent(event)
  await settle()
  assert.equal(host.record.followups.length, 1, '重连重放不能变成回两遍')
})

test('聊天会话默认只留发消息两个工具，宿主的全局工具被摘掉', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0 } }))
  backend.emitEvent(privateEvent())
  await settle()

  assert.equal(host.record.restricts.length, 1, '应该对这条会话下过一次工具限制')
  const deny = host.record.restricts[0].deny
  assert.ok(deny.includes('qq_kick'), '群管理工具不该出现在聊天会话里')
  assert.ok(deny.includes('read_file'), '文件工具不该出现在聊天会话里')
  assert.ok(!deny.includes('qq_reply'), '自己的工具不能被自己摘掉')
})

test('打开 allowHostTools 才不摘全局工具（这是明确的冒险开关）', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 0, allowHostTools: true } }))
  backend.emitEvent(privateEvent())
  await settle()
  assert.equal(host.record.restricts.length, 0)
})

test('投递失败不吃掉消息，也不占用冷却', async (t) => {
  const { backend, host } = await boot(t, switches({ chat: { cooldownSeconds: 60 } }), {
    onCreate: () => {
      throw new Error('宿主拒绝建会话')
    },
  })
  backend.emitEvent(privateEvent({ message_id: 501 }))
  await settle()
  assert.equal(host.record.followups.length, 0)

  // 冷却 60 秒，但上一条根本没投递成功，所以这一条必须还会尝试。
  backend.emitEvent(privateEvent({ message_id: 502 }))
  await settle()
  assert.equal(host.record.created.length, 2, '失败不该把下一分钟也锁死')
})
