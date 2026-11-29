/**
 * Diagnostics: "is this thing alive, and who is it".
 *
 * These are the questions the old `nc.ps1 status` answered by hand. They are
 * plain OneBot 11 reads, so any backend can answer them — no local script, no
 * HTTP shim.
 */

import { defineFeature } from './registry.js'

export const diagnosticsFeature = defineFeature({
  id: 'diagnostics',
  title: '状态与账号信息',
  description: '看机器人是谁、在线没、后端版本、好友列表；出问题时先用它定位，不用去翻日志。',
  group: '状态',
  defaultEnabled: true,
  defaultAccess: 'everyone',
  defaultConfig: {},

  tools(ctx) {
    return [
      {
        name: 'qq_login_info',
        description: '当前登录的账号信息（QQ 号、昵称）。',
        parameters: {},
        async execute() {
          return { success: true, data: await ctx.call('get_login_info') }
        },
      },
      {
        name: 'qq_status',
        description: '后端在线状态（是否在线、是否良好）和通道当前使用的后端。后端报错时如实返回失败，不要当成正常。',
        parameters: {},
        async execute() {
          const channel = ctx.status()
          try {
            const status = await ctx.call('get_status')
            return { success: true, channel, data: status }
          } catch (error) {
            // "online: unknown" reported as success is exactly the fake-success
            // this project refuses to ship.
            return { success: false, channel, error: error?.message ?? String(error) }
          }
        },
      },
      {
        name: 'qq_version',
        description: '后端自报的实现名与版本，用来确认现在接的是 NapCat / SnowCat / LLBot（原 LLOneBot）/ Lagrange 哪一家。',
        parameters: {},
        async execute() {
          return { success: true, data: await ctx.call('get_version_info') }
        },
      },
      {
        name: 'qq_friend_list',
        description: '好友列表（大号可能很长，谨慎调用）。',
        parameters: {},
        async execute() {
          return { success: true, data: await ctx.call('get_friend_list') }
        },
      },
      {
        name: 'qq_stranger_info',
        description: '查一个陌生人的公开资料（昵称、性别、年龄等）。',
        parameters: {
          user_id: { type: 'string', required: true, description: '目标 QQ 号' },
        },
        async execute(args) {
          return { success: true, data: await ctx.call('get_stranger_info', { user_id: String(args.user_id) }) }
        },
      },
    ]
  },
})
