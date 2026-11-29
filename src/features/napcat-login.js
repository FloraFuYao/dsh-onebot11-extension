/**
 * Re-login without touching the client window — for the two protocol sides that
 * are still alive.
 *
 * This is the one capability in the old script set that *cannot* be expressed as
 * a OneBot 11 action, because it talks to the protocol side's own WebUI while the
 * bot is offline. Two providers, two very different auth schemes:
 *
 *   NapCat (default 6099)
 *     POST /api/auth/login            {"hash": sha256(webuiToken + ".napcat")}
 *     POST /api/QQLogin/RefreshQRcode Authorization: Bearer <credential>
 *     The QR image is written by NapCat into its own cache directory; we return
 *     the configured path and whether it exists, and never guess the token.
 *
 *   LLBot / LLOneBot (default 3080)
 *     Every request carries X-Webui-Token: sha256(webuiPassword) — the password
 *     itself never leaves this file. GET /api/login-qrcode answers with
 *     {pngBase64QrcodeData, qrcodeUrl, expireTime}, so we can *write* the image
 *     instead of only pointing at it.
 *
 * The feature id stays `napcat-login`: it is what existing config files already
 * key on, and renaming it would silently drop the user's settings.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import qrcodeTerminal from 'qrcode-terminal'
import { defineFeature } from './registry.js'

/** @param {string} token */
const napcatHash = (token) => createHash('sha256').update(`${token}.napcat`).digest('hex')
/** @param {string} password */
const llbotHash = (password) => createHash('sha256').update(password).digest('hex')

const DEFAULT_WEBUI = Object.freeze({
  napcat: 'http://127.0.0.1:6099',
  llbot: 'http://127.0.0.1:3080',
})

/**
 * 把二维码内容渲染成**终端能直接显示的字符块**。
 *
 * 为什么不是只给 PNG：真到掉线要扫码的时候，人多半在手机旁边、电脑上只有一个终端。
 * 字符二维码直接贴在对话里就能扫，不用再开图片窗口、也不用配反代把图送出去。
 *
 * @param {string} payload 二维码里装的内容（通常是一个 URL）
 * @returns {Promise<string|null>}
 */
function renderAscii(payload) {
  const text = String(payload ?? '').trim()
  if (!text) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      qrcodeTerminal.generate(text, { small: true }, (art) => resolve(String(art ?? '') || null))
    } catch {
      resolve(null)
    }
  })
}

/**
 * 二维码固定落在这一个文件上，每次抓码覆盖它。
 *
 * 为什么不给每张码一个新文件名：扫码的人只想要"现在这张码"，不是一堆历史图片。
 * 固定路径意味着在 DSH 里对同一个文件重复 `present` 就行，不会每次都弹一个新窗口；
 * 也能把它写进自己的脚本/桌面快捷方式里反复用。
 */
function stableQrcodePath() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'onebot11-extension', 'qrcode.png')
}

/**
 * 把抓到的二维码落到那个固定文件，返回路径。
 * @param {Buffer} bytes
 * @returns {string}
 */
function publishQrcode(bytes) {
  const target = stableQrcodePath()
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  return target
}

export const napcatLoginFeature = defineFeature({
  id: 'napcat-login',
  title: '协议端重登（WebUI）',
  description:
    '协议端掉线时用它取 WebUI 凭证、刷新登录二维码，不用去点客户端窗口。支持 NapCat（6099，token）和 LLBot/LLOneBot（3080，WebUI 密码）。默认关闭；工具名沿用 qq_napcat_* 是为了兼容已有配置。',
  group: '高级',
  defaultEnabled: false,
  defaultAccess: 'admin',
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
      hint: '两家 WebUI 的鉴权方式完全不同，选错了会一直 401',
    },
    { key: 'webuiUrl', label: 'WebUI 地址', type: 'text', placeholder: '留空 = 按协议端用默认端口', hint: 'NapCat 6099，LLBot 3080；注意不是 OneBot 那个端口' },
    { key: 'token', label: 'WebUI token / 密码', type: 'secret', hint: 'NapCat 填 WebUI token；LLBot 填 WebUI 密码（bin/llbot/data/webui_token.txt）' },
    { key: 'qrcodePath', label: '二维码路径', type: 'text', placeholder: '留空 = DSH_HOME\\onebot11-extension\\qrcode-llbot.png', hint: 'LLBot 会把码写到这里；NapCat 只按这个路径检查文件在不在' },
  ],

  tools(ctx) {
    const provider = () => (String(ctx.config.provider ?? '').trim() === 'llbot' ? 'llbot' : 'napcat')
    const base = () =>
      String(ctx.config.webuiUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_WEBUI[provider()]
    const requireSecret = () => {
      const secret = String(ctx.config.token ?? '').trim()
      if (!secret) {
        throw new Error(
          provider() === 'llbot'
            ? '还没填 WebUI 密码，先去设置页补上（LLBot 的密码在 bin/llbot/data/webui_token.txt）。'
            : '还没填 WebUI token，先去设置页补上。',
        )
      }
      return secret
    }

    /** @param {string} path @param {{method?: string, body?: unknown, headers?: Record<string,string>}} [init] */
    const request = async (path, init = {}) => {
      const response = await fetch(`${base()}${path}`, {
        method: init.method ?? 'POST',
        headers: {
          'content-type': 'application/json',
          ...(init.headers ?? {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
      const text = await response.text()
      let json = null
      try {
        json = text ? JSON.parse(text) : null
      } catch {
        json = { raw: text.slice(0, 400) }
      }
      return { status: response.status, ok: response.ok, body: json }
    }

    /** NapCat: exchange the token for a short-lived credential. */
    const napcatCredential = async (token) => {
      const login = await request('/api/auth/login', { body: { hash: napcatHash(token) } })
      return login.body?.data?.Credential ?? login.body?.data?.credential ?? null
    }

    /** LLBot: prove the password works, on the cheapest authenticated endpoint. */
    const llbotAuthHeaders = (password) => ({ 'x-webui-token': llbotHash(password) })

    return [
      {
        name: 'qq_napcat_auth',
        description:
          '验证 WebUI 凭证是否可用（NapCat 换取短期凭证 / LLBot 校验 WebUI 密码），不返回凭证本身，也不回显 token。',
        parameters: { actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' } },
        async execute() {
          const secret = requireSecret()

          if (provider() === 'llbot') {
            const probe = await request('/api/quick-login-list', {
              method: 'GET',
              headers: llbotAuthHeaders(secret),
            })
            const ok = probe.ok && probe.body?.success !== false
            return {
              success: ok,
              provider: 'llbot',
              httpStatus: probe.status,
              ...(ok ? {} : { body: probe.body }),
            }
          }

          const result = await request('/api/auth/login', { body: { hash: napcatHash(secret) } })
          const credential = result.body?.data?.Credential ?? result.body?.data?.credential ?? null
          return {
            success: Boolean(credential),
            provider: 'napcat',
            httpStatus: result.status,
            credential: credential ? '已获取' : null,
            ...(credential ? {} : { body: result.body }),
          }
        },
      },
      {
        name: 'qq_napcat_qrcode',
        description:
          '刷新登录二维码。返回两样：qrcodeAscii 是终端字符二维码（直接贴在对话/终端里就能扫，不用开图片窗口），qrcodePath 是固定路径的 PNG（每次都覆盖同一个文件）。',
        parameters: { actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' } },
        async execute() {
          const secret = requireSecret()
          const configured = String(ctx.config.qrcodePath ?? '').trim()

          if (provider() === 'llbot') {
            const answer = await request('/api/login-qrcode', {
              method: 'GET',
              headers: llbotAuthHeaders(secret),
            })
            const data = answer.body?.data ?? null
            const base64 = typeof data?.pngBase64QrcodeData === 'string' ? data.pngBase64QrcodeData : ''
            if (!answer.ok || !base64) {
              return {
                success: false,
                provider: 'llbot',
                httpStatus: answer.status,
                error: answer.ok ? '协议端没给出二维码（可能正在登录或还没就绪）' : 'WebUI 拒绝了这次请求，检查地址与密码',
                body: answer.body,
              }
            }
            const bytes = Buffer.from(base64.replace(/^data:image\/\w+;base64,/, ''), 'base64')
            let target
            try {
              target = publishQrcode(bytes)
            } catch (error) {
              return {
                success: false,
                provider: 'llbot',
                error: `二维码拿到了但写不进 ${stableQrcodePath()}：${error?.message ?? error}`,
                qrcodePath: stableQrcodePath(),
                expireSeconds: Number(data?.expireTime ?? 0) || null,
              }
            }
            const qrcodeUrl = typeof data?.qrcodeUrl === 'string' ? data.qrcodeUrl : null
            return {
              success: true,
              provider: 'llbot',
              qrcodePath: target,
              qrcodeBytes: bytes.length,
              qrcodeUrl,
              qrcodeAscii: await renderAscii(qrcodeUrl),
              expireSeconds: Number(data?.expireTime ?? 0) || null,
            }
          }

          const credential = await napcatCredential(secret)
          if (!credential) {
            const login = await request('/api/auth/login', { body: { hash: napcatHash(secret) } })
            return { success: false, provider: 'napcat', error: '登录 WebUI 失败，检查 token', body: login.body }
          }
          const refreshed = await request('/api/QQLogin/RefreshQRcode', {
            headers: { authorization: `Bearer ${credential}` },
          })
          // NapCat 把码写进它自己的缓存目录；复制到固定路径，调用方只需要认一个文件。
          const source = configured || ''
          const exists = source ? existsSync(source) : false
          let target = null
          if (exists) {
            try {
              target = publishQrcode(readFileSync(source))
            } catch {
              target = null
            }
          }
          // 字符码要的是二维码内容（URL），不是 PNG：NapCat 单独提供了这个接口。
          const qr = await request('/api/QQLogin/GetQQLoginQrcode', {
            headers: { authorization: `Bearer ${credential}` },
          })
          const qrcodeUrl = typeof qr.body?.data?.qrcode === 'string' ? qr.body.data.qrcode : null
          let qrcodeFresh = false
          try {
            qrcodeFresh = exists ? Date.now() - statSync(source).mtimeMs < 120_000 : false
          } catch {
            qrcodeFresh = false
          }
          return {
            success: refreshed.ok,
            provider: 'napcat',
            httpStatus: refreshed.status,
            qrcodePath: target ?? (configured || null),
            qrcodeSourcePath: source || null,
            qrcodeExists: exists,
            qrcodeFresh,
            qrcodeAscii: await renderAscii(qrcodeUrl),
          }
        },
      },
    ]
  },
})
