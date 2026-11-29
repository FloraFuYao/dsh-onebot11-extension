/**
 * Interaction skills: profile like and poke. Both are ordinary OneBot 11 actions
 * with canonical extension names, so they work on any backend that has them and
 * fail loudly on the ones that do not.
 *
 * Admin gating lives in the application (see `src/app.js`): a feature declares
 * `defaultAccess` and the settings card can switch it per feature, so this file
 * only describes *what* the tools do.
 */

import { defineFeature } from './registry.js'

/** @param {string|number} id */
const asId = (id) => String(id).trim()

export const adminFeature = defineFeature({
  id: 'admin',
  title: '互动：名片赞与戳一戳',
  description: '名片赞、戳一戳、撤回消息。走通道的规范动作（ext.like_user / ext.poke_*），后端不支持时明确报错。',
  group: '互动',
  defaultEnabled: true,
  defaultAccess: 'admin',
  defaultConfig: {},

  tools(ctx) {
    return [
      {
        name: 'qq_like',
        description: '给指定 QQ 号的名片点赞（1-10 次）。',
        parameters: {
          user_id: { type: 'string', required: true, description: '目标 QQ 号' },
          times: { type: 'number', description: '点赞次数，1-10，默认 1' },
          actor: { type: 'string', description: '发起人 QQ 号，用于权限校验' },
        },
        async execute(args) {
          const times = Math.min(10, Math.max(1, Math.trunc(Number(args.times ?? 1))))
          const data = await ctx.call('ext.like_user', { user_id: asId(args.user_id), times })
          return { success: true, action: 'ext.like_user', times, data }
        },
      },
      {
        name: 'qq_poke',
        description: '戳一戳。给 group_id 就是戳群成员，只给 user_id 就是戳好友。',
        parameters: {
          user_id: { type: 'string', required: true, description: '目标 QQ 号' },
          group_id: { type: 'string', description: '群号；不填表示私聊戳' },
          actor: { type: 'string', description: '发起人 QQ 号' },
        },
        async execute(args) {
          if (args.group_id) {
            return {
              success: true,
              data: await ctx.call('ext.poke_group', { group_id: asId(args.group_id), user_id: asId(args.user_id) }),
            }
          }
          return { success: true, data: await ctx.call('ext.poke_private', { user_id: asId(args.user_id) }) }
        },
      },
      {
        name: 'qq_recall',
        description: '撤回一条消息（两分钟内的才可能成功，失败如实返回原因）。',
        parameters: {
          message_id: { type: 'string', required: true, description: '消息 ID' },
          actor: { type: 'string', description: '发起人 QQ 号' },
        },
        async execute(args) {
          const data = await ctx.call('delete_msg', { message_id: asId(args.message_id) })
          return { success: true, action: 'delete_msg', data }
        },
      },
    ]
  },
})
