/**
 * The NapCat-era scripts, re-expressed as features: everything here used to need
 * a .ps1 on the machine. If a capability is *not* here, that is on purpose —
 * persona text, behaviour rules, credentials and machine paths stay in config.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeBackend } from 'dsh-onebot11-backend'
import { BotApp } from '../src/app.js'
import { builtinFeatures } from '../src/features/index.js'

const channel = (wsUrl) => ({
  backends: [{ id: 'only', adapter: 'fake', transport: { type: 'ws', url: wsUrl } }],
  failover: { healthIntervalMs: 0 },
})

function switches(on) {
  const out = {}
  for (const feature of builtinFeatures) out[feature.id] = { enabled: false }
  for (const [id, value] of Object.entries(on)) out[id] = value === true ? { enabled: true } : { enabled: true, ...value }
  return out
}

async function boot(t, features, admins = ['1']) {
  const backend = await new FakeBackend().start()
  const app = new BotApp({ config: { channel: channel(backend.wsUrl), admins, features } })
  t.after(async () => {
    await app.stop()
    await backend.stop()
  })
  await app.start()
  return { backend, app }
}

test('diagnostics answers the old "nc.ps1 status" questions', async (t) => {
  const { backend, app } = await boot(t, switches({ diagnostics: true }))
  const tools = app.toolDefinitions()
  for (const name of ['qq_login_info', 'qq_status', 'qq_version', 'qq_friend_list', 'qq_stranger_info']) {
    assert.ok(tools.some((tool) => tool.name === name), `missing ${name}`)
  }

  const login = await tools.find((tool) => tool.name === 'qq_login_info').execute({})
  assert.equal(login.data.nickname, 'fake-bot')

  const version = await tools.find((tool) => tool.name === 'qq_version').execute({})
  assert.equal(version.data.app_name, 'fake')

  const status = await tools.find((tool) => tool.name === 'qq_status').execute({})
  assert.equal(status.data.online, true)
  assert.ok(status.channel)
})

test('messaging covers emoji reactions, read marks and single-message reads', async (t) => {
  const { backend, app } = await boot(t, switches({ messaging: { access: 'everyone' } }))
  const tools = app.toolDefinitions()

  await tools.find((tool) => tool.name === 'qq_emoji_like').execute({ message_id: '9' })
  assert.equal(backend.calls.at(-1).action, 'set_msg_emoji_like')
  assert.equal(backend.calls.at(-1).params.emoji_id, '128077')

  await tools.find((tool) => tool.name === 'qq_mark_read').execute({})
  assert.equal(backend.calls.at(-1).action, 'mark_msg_as_read')

  await tools.find((tool) => tool.name === 'qq_get_msg').execute({ message_id: '9' })
  assert.equal(backend.calls.at(-1).action, 'get_msg')
})

test('group covers names, titles, notices, essence and requests', async (t) => {
  const { backend, app } = await boot(t, switches({ group: true }))
  const tools = app.toolDefinitions()
  const run = (name, args) => tools.find((tool) => tool.name === name).execute({ actor: '1', ...args })

  await run('qq_set_group_name', { group_id: '1', name: '新群名' })
  assert.equal(backend.calls.at(-1).action, 'set_group_name')
  assert.equal(backend.calls.at(-1).params.group_name, '新群名')

  await run('qq_set_special_title', { group_id: '1', user_id: '2', title: '课长' })
  assert.equal(backend.calls.at(-1).action, 'set_group_special_title')

  await run('qq_group_notice_list', { group_id: '1' })
  assert.equal(backend.calls.at(-1).action, 'get_group_notice')

  await run('qq_essence', { group_id: '1' })
  assert.equal(backend.calls.at(-1).action, 'get_essence_msg_list')
  await run('qq_essence', { group_id: '1', message_id: '7' })
  assert.equal(backend.calls.at(-1).action, 'set_essence_msg')

  await run('qq_handle_request', { flag: 'abc', approve: true })
  assert.equal(backend.calls.at(-1).action, 'set_friend_add_request')
  await run('qq_handle_request', { flag: 'abc', approve: false, group_id: '1' })
  assert.equal(backend.calls.at(-1).action, 'set_group_add_request')

  await run('qq_group_honor', { group_id: '1' })
  assert.equal(backend.calls.at(-1).action, 'get_group_honor_info')
})

test('the NapCat re-login feature hashes the token and never echoes it', async (t) => {
  const seen = []
  const token = 'test-token'
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
      seen.push({ url: req.url, body, auth: req.headers.authorization })
      if (req.url === '/api/auth/login') {
        const expected = createHash('sha256').update(`${token}.napcat`).digest('hex')
        const ok = body?.hash === expected
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
        res.end(JSON.stringify(ok ? { code: 0, data: { Credential: 'cred-1' } } : { code: -1 }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 0, data: {} }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const { app } = await boot(t, switches({ 'napcat-login': { webuiUrl: `http://127.0.0.1:${port}`, token } }))
  const auth = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_auth')
  const result = await auth.execute({ actor: '1' })
  assert.equal(result.success, true)
  assert.equal(result.credential, '已获取')
  assert.equal(JSON.stringify(result).includes(token), false, 'the token must not appear in the result')

  const qr = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_qrcode')
  const qrResult = await qr.execute({ actor: '1' })
  assert.equal(qrResult.success, true)
  assert.equal(seen.at(-1).auth, 'Bearer cred-1')
})

test('the re-login feature refuses to act without a token', async (t) => {
  const { app } = await boot(t, switches({ 'napcat-login': { webuiUrl: 'http://127.0.0.1:1', token: '' } }))
  const auth = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_auth')
  await assert.rejects(() => auth.execute({ actor: '1' }), /token/)
})

test('the LLBot provider authenticates with the hashed WebUI password and writes the QR', async (t) => {
  const password = 'webui-pass'
  const qrBytes = Buffer.from('not-a-real-png-but-bytes-are-enough')
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, token: req.headers['x-webui-token'] })
    const expected = createHash('sha256').update(password).digest('hex')
    if (req.headers['x-webui-token'] !== expected) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: false, message: 'Token校验失败' }))
      return
    }
    if (req.url === '/api/login-qrcode') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          success: true,
          data: {
            pngBase64QrcodeData: qrBytes.toString('base64'),
            qrcodeUrl: 'https://qr.example/abc',
            expireTime: 120,
          },
        }),
      )
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: true, data: [] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const qrcodePath = join(tmpdir(), `llbot-qrcode-${process.pid}-${Date.now()}.png`)
  t.after(() => rmSync(qrcodePath, { force: true }))

  const { app } = await boot(
    t,
    switches({
      'napcat-login': { provider: 'llbot', webuiUrl: `http://127.0.0.1:${port}`, token: password, qrcodePath },
    }),
  )

  const auth = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_auth')
  const authResult = await auth.execute({ actor: '1' })
  assert.equal(authResult.success, true)
  assert.equal(authResult.provider, 'llbot')
  assert.equal(JSON.stringify(authResult).includes(password), false, 'the password must not appear in the result')

  const qr = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_qrcode')
  const qrResult = await qr.execute({ actor: '1' })
  assert.equal(qrResult.success, true)
  assert.equal(qrResult.provider, 'llbot')
  // 固定落点：同一张图反复覆盖，不按配置路径另开新文件（否则每抓一次就多一个图片）
  assert.ok(qrResult.qrcodePath.endsWith('onebot11-extension\\qrcode.png') || qrResult.qrcodePath.endsWith('onebot11-extension/qrcode.png'))
  assert.equal(qrResult.expireSeconds, 120)
  assert.equal(qrResult.qrcodeUrl, 'https://qr.example/abc')
  assert.ok(existsSync(qrResult.qrcodePath), '二维码要落在固定路径上')
  assert.deepEqual(readFileSync(qrResult.qrcodePath), qrBytes)
  assert.equal(typeof qrResult.qrcodeAscii, 'string', '要能直接在终端/对话里渲染扫码')
  assert.ok(qrResult.qrcodeAscii.length > 20)
})

test('a wrong LLBot WebUI password fails honestly instead of pretending', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: false, message: 'Token校验失败' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const { app } = await boot(
    t,
    switches({ 'napcat-login': { provider: 'llbot', webuiUrl: `http://127.0.0.1:${port}`, token: 'nope' } }),
  )
  const auth = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_auth')
  const result = await auth.execute({ actor: '1' })
  assert.equal(result.success, false)
  assert.equal(result.httpStatus, 403)

  const qr = app.toolDefinitions().find((tool) => tool.name === 'qq_napcat_qrcode')
  const qrResult = await qr.execute({ actor: '1' })
  assert.equal(qrResult.success, false)
  assert.match(String(qrResult.error), /WebUI/)
})
