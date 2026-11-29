/**
 * Example feature: a capability implemented *outside* OneBot.
 *
 * "Like a profile card" is not always a standard action. Some deployments only
 * expose it through a local HTTP shim (a reverse proxy that talks to the client
 * tool, or a helper service someone wrote). This feature shows the documented
 * escape hatch: a feature may call whatever it owns, as long as it keeps the
 * same contract — admin gating, honest errors, no secrets in code.
 *
 * It is disabled by default on purpose: it needs an endpoint the user must set.
 */

import { defineFeature } from './registry.js'

/** @param {string|number} qq */
const asId = (qq) => String(qq).trim()

export const likeProxyFeature = defineFeature({
  id: 'like-proxy',
  title: '名片赞（走外部 HTTP）',
  description:
    '备用：当后端没有点赞动作时，改由你自己的反向代理 / 本地服务完成。配置 endpoint 与可选 token。默认关闭。',
  group: '高级',
  defaultEnabled: false,
  defaultAccess: 'admin',
  defaultConfig: { endpoint: '', token: '' },

  fields: [
    { key: 'endpoint', label: '外部服务地址', type: 'text', placeholder: 'http://127.0.0.1:8787/like', hint: '你的反向代理或本地服务，收到 {qq, times} 后自己去点赞' },
    { key: 'token', label: '访问令牌', type: 'secret', hint: '留空表示不带 Authorization 头' },
  ],

  tools(ctx) {
    const config = ctx.config
    return [
      {
        name: 'qq_like_via_proxy',
        description:
          '通过外部 HTTP 服务给名片点赞。需要先在功能配置里填 endpoint；只有管理员可以调用。',
        parameters: {
          user_id: { type: 'string', required: true, description: '目标 QQ 号' },
          times: { type: 'number', description: '次数 1-10，默认 1' },
          actor: { type: 'string', description: '发起人 QQ 号' },
        },
        async execute(args) {
          const endpoint = String(config.endpoint ?? '').trim()
          if (!endpoint) throw new Error('这个功能还没配置 endpoint，先去设置页填上。')

          const times = Math.min(10, Math.max(1, Math.trunc(Number(args.times ?? 1))))
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
            },
            body: JSON.stringify({ qq: asId(args.user_id), times }),
          })
          const text = await response.text()
          if (!response.ok) {
            throw new Error(`外部服务返回 ${response.status}：${text.slice(0, 200)}`)
          }
          let data = null
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = { raw: text.slice(0, 200) }
          }
          return { success: true, action: 'http-like', times, data }
        },
      },
    ]
  },

  onStart(ctx) {
    if (!String(ctx.config.endpoint ?? '').trim()) {
      ctx.logger.info?.('[like-proxy] 未配置 endpoint，工具会在调用时报错，这是预期行为')
    }
  },
})
