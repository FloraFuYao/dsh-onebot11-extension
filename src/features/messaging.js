/**
 * Messaging skills: everything a OneBot 11 backend can *send*.
 *
 * Each tool is a thin, honest wrapper: it builds standard segments, calls one
 * canonical action, and lets the channel report "this backend cannot do that".
 * No tool invents a fallback that pretends to have sent something.
 */

import { defineFeature } from './registry.js'

/** @param {string|number} id */
const asId = (id) => String(id).trim()

/** @param {Record<string, any>} args */
function targetOf(args) {
  if (args.group_id) return { kind: 'group', action: 'send_group_msg', params: { group_id: asId(args.group_id) } }
  if (args.user_id) return { kind: 'private', action: 'send_private_msg', params: { user_id: asId(args.user_id) } }
  throw new Error('需要 group_id 或 user_id 指定发到哪')
}

export const messagingFeature = defineFeature({
  id: 'messaging',
  title: '发消息与媒体',
  description:
    '发文字 / 图片 / 语音 / 表情、带引用回复、合并转发、读历史。全部走标准消息段；后端不支持某段类型时会明确报错。',
  group: '消息',
  defaultEnabled: true,
  defaultAccess: 'admin',
  defaultConfig: {},

  tools(ctx) {
    const send = (args, segments) => {
      const target = targetOf(args)
      return ctx.call(target.action, { ...target.params, message: segments })
    }

    return [
      {
        name: 'qq_send_text',
        description: '发一条纯文本消息到群或私聊。',
        parameters: {
          text: { type: 'string', required: true, description: '正文' },
          group_id: { type: 'string', description: '群号；与 user_id 二选一' },
          user_id: { type: 'string', description: 'QQ 号；与 group_id 二选一' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const data = await send(args, [{ type: 'text', data: { text: String(args.text) } }])
          return { success: true, data }
        },
      },
      {
        name: 'qq_send_image',
        description: '发一张图片（file 支持 http(s)/file/base64 前缀，取决于后端）。',
        parameters: {
          file: { type: 'string', required: true, description: '图片地址或 base64' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const data = await send(args, [{ type: 'image', data: { file: String(args.file) } }])
          return { success: true, data }
        },
      },
      {
        name: 'qq_send_voice',
        description: '发一条语音。合成由别的服务负责，这里只负责发送。',
        parameters: {
          file: { type: 'string', required: true, description: '语音文件地址' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const data = await send(args, [{ type: 'record', data: { file: String(args.file) } }])
          return { success: true, data }
        },
      },
      {
        name: 'qq_send_face',
        description: '发一个 QQ 内置表情（按表情 id）。',
        parameters: {
          id: { type: 'string', required: true, description: '表情 id，例如 178' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const data = await send(args, [{ type: 'face', data: { id: asId(args.id) } }])
          return { success: true, data }
        },
      },
      {
        name: 'qq_reply',
        description: '引用一条消息并回复文本。',
        parameters: {
          message_id: { type: 'string', required: true, description: '要引用的消息 id' },
          text: { type: 'string', required: true, description: '正文' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const data = await send(args, [
            { type: 'reply', data: { id: asId(args.message_id) } },
            { type: 'text', data: { text: String(args.text) } },
          ])
          return { success: true, data }
        },
      },
      {
        name: 'qq_history',
        description: '拉取群或私聊的最近消息。',
        parameters: {
          count: { type: 'number', description: '条数，默认 20，上限 100' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          const count = Math.min(100, Math.max(1, Math.trunc(Number(args.count ?? 20))))
          const action = args.group_id ? 'get_group_msg_history' : 'get_friend_msg_history'
          const key = args.group_id ? { group_id: asId(args.group_id) } : { user_id: asId(args.user_id) }
          return { success: true, data: await ctx.call(action, { ...key, count }) }
        },
      },
      {
        name: 'qq_send_forward',
        description: '把一串消息 id 合成合并转发发出（仅管理员）。',
        parameters: {
          message_ids: { type: 'array', description: '消息 id 数组' },
          group_id: { type: 'string' },
          user_id: { type: 'string' },
          actor: { type: 'string' },
        },
        async execute(args) {
          const ids = Array.isArray(args.message_ids) ? args.message_ids.map(asId) : []
          if (ids.length === 0) throw new Error('message_ids 不能为空')
          return { success: true, data: await send(args, [{ type: 'forward', data: { id: ids } }]) }
        },
      },
      {
        name: 'qq_emoji_like',
        description: '给一条消息贴表情回应（需要后端支持 set_msg_emoji_like）。',
        parameters: {
          message_id: { type: 'string', required: true },
          emoji_id: { type: 'string', description: '表情 id，默认 128077（点赞）' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_msg_emoji_like', {
              message_id: asId(args.message_id),
              emoji_id: String(args.emoji_id ?? '128077'),
            }),
          }
        },
      },
      {
        name: 'qq_mark_read',
        description: '把一段会话标为已读。',
        parameters: { actor: { type: 'string' } },
        async execute() {
          return { success: true, data: await ctx.call('mark_msg_as_read', {}) }
        },
      },
      {
        name: 'qq_get_msg',
        description: '按消息 id 取回单条消息。',
        parameters: { message_id: { type: 'string', required: true }, actor: { type: 'string' } },
        async execute(args) {
          return { success: true, data: await ctx.call('get_msg', { message_id: asId(args.message_id) }) }
        },
      },
    ]
  },
})
