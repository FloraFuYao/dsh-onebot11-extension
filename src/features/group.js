/**
 * Group management and group data.
 *
 * Split from `admin` on purpose: `admin` is "act on a person" (like, recall,
 * mute), this feature is "act on a group" (kick, whole-ban, cards, admins,
 * announcements). Different risk, different switch.
 */

import { defineFeature } from './registry.js'

/** @param {string|number} id */
const asId = (id) => String(id).trim()

export const groupFeature = defineFeature({
  id: 'group',
  title: '群管理与群资料',
  description:
    '踢人、禁言、全员禁言、改名片 / 头衔 / 群名、设管理、群公告、群列表与成员查询、群文件。是否只给管理员用，在设置页里逐个功能切换。',
  group: '群管理',
  defaultEnabled: true,
  defaultAccess: 'admin',
  defaultConfig: {},

  tools(ctx) {
    return [
      {
        name: 'qq_kick',
        description: '把成员移出群（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string', required: true },
          reject: { type: 'boolean', description: '是否同时拒绝再次加群' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_kick', {
              group_id: asId(args.group_id),
              user_id: asId(args.user_id),
              reject_add_request: args.reject === true,
            }),
          }
        },
      },
      {
        name: 'qq_ban',
        description: '禁言 / 解除禁言某个群成员（0 分钟表示解除）。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string', required: true },
          minutes: { type: 'number', description: '分钟数 0-10，默认 10' },
          actor: { type: 'string' },
        },
        async execute(args) {
          const minutes = Math.min(10, Math.max(0, Math.trunc(Number(args.minutes ?? 10))))
          return {
            success: true,
            data: await ctx.call('set_group_ban', {
              group_id: asId(args.group_id),
              user_id: asId(args.user_id),
              duration: minutes * 60,
            }),
            minutes,
          }
        },
      },
      {
        name: 'qq_whole_ban',
        description: '开启 / 关闭全员禁言（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          enable: { type: 'boolean', description: 'true 开、false 关，默认开' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_whole_ban', {
              group_id: asId(args.group_id),
              enable: args.enable !== false,
            }),
          }
        },
      },
      {
        name: 'qq_set_card',
        description: '改群名片（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string', required: true },
          card: { type: 'string', description: '新名片，留空表示清空' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_card', {
              group_id: asId(args.group_id),
              user_id: asId(args.user_id),
              card: String(args.card ?? ''),
            }),
          }
        },
      },
      {
        name: 'qq_set_admin',
        description: '设置 / 取消群管理员（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string', required: true },
          enable: { type: 'boolean', description: 'true 设、false 撤' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_admin', {
              group_id: asId(args.group_id),
              user_id: asId(args.user_id),
              enable: args.enable !== false,
            }),
          }
        },
      },
      {
        name: 'qq_group_notice',
        description: '发群公告（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          content: { type: 'string', required: true },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('send_group_notice', {
              group_id: asId(args.group_id),
              content: String(args.content),
            }),
          }
        },
      },
      {
        name: 'qq_group_info',
        description: '查群资料；传 group_id 不填则查群列表。',
        parameters: {
          group_id: { type: 'string', description: '群号；不填返回群列表' },
          no_cache: { type: 'boolean' },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
        },
        async execute(args) {
          if (!args.group_id) {
            return { success: true, data: await ctx.call('get_group_list', {}) }
          }
          return {
            success: true,
            data: await ctx.call('get_group_info', { group_id: asId(args.group_id), no_cache: args.no_cache === true }),
          }
        },
          actor: { type: 'string', description: '发起人 QQ 号（管理员），用于权限校验' },
      },
      {
        name: 'qq_member_info',
        description: '查成员：传 user_id 查个人，不传返回成员列表（大群慎用）。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string' },
          no_cache: { type: 'boolean' },
        },
        async execute(args) {
          if (args.user_id) {
            return {
              success: true,
              data: await ctx.call('get_group_member_info', {
                group_id: asId(args.group_id),
                user_id: asId(args.user_id),
                no_cache: args.no_cache === true,
              }),
            }
          }
          return {
            success: true,
            data: await ctx.call('get_group_member_list', { group_id: asId(args.group_id) }),
          }
        },
      },
      {
        name: 'qq_group_files',
        description: '列群文件；给 file_id + folder 时删除该文件（仅管理员）。',
        parameters: {
          group_id: { type: 'string', required: true },
          delete_file_id: { type: 'string', description: '要删除的文件 id，仅管理员' },
          actor: { type: 'string' },
        },
        async execute(args) {
          if (args.delete_file_id) {
            return {
              success: true,
              data: await ctx.call('delete_group_file', {
                group_id: asId(args.group_id),
                file_id: asId(args.delete_file_id),
              }),
            }
          }
          return {
            success: true,
            data: await ctx.call('get_group_root_files', { group_id: asId(args.group_id) }),
          }
        },
      },
      {
        name: 'qq_group_upload',
        description: '上传群文件（仅管理员；需要后端支持本地文件或 URL）。',
        parameters: {
          group_id: { type: 'string', required: true },
          file: { type: 'string', required: true, description: '文件路径或 URL' },
          name: { type: 'string', description: '显示名' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('upload_group_file', {
              group_id: asId(args.group_id),
              file: String(args.file),
              name: String(args.name ?? ''),
            }),
          }
        },
      },
      {
        name: 'qq_set_group_name',
        description: '改群名。',
        parameters: {
          group_id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_name', { group_id: asId(args.group_id), group_name: String(args.name) }),
          }
        },
      },
      {
        name: 'qq_set_special_title',
        description: '给群成员设专属头衔。',
        parameters: {
          group_id: { type: 'string', required: true },
          user_id: { type: 'string', required: true },
          title: { type: 'string', required: true, description: '头衔，留空表示清除' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('set_group_special_title', {
              group_id: asId(args.group_id),
              user_id: asId(args.user_id),
              special_title: String(args.title ?? ''),
            }),
          }
        },
      },
      {
        name: 'qq_group_notice_list',
        description: '读群公告。',
        parameters: { group_id: { type: 'string', required: true }, actor: { type: 'string' } },
        async execute(args) {
          return { success: true, data: await ctx.call('get_group_notice', { group_id: asId(args.group_id) }) }
        },
      },
      {
        name: 'qq_essence',
        description: '精华消息：不填 message_id 时列出来，填了就是设/撤。',
        parameters: {
          group_id: { type: 'string', required: true },
          message_id: { type: 'string', description: '要设为精华或从精华移除的消息 id' },
          remove: { type: 'boolean', description: 'true 表示移除精华' },
          actor: { type: 'string' },
        },
        async execute(args) {
          if (!args.message_id) {
            return { success: true, data: await ctx.call('get_essence_msg_list', { group_id: asId(args.group_id) }) }
          }
          const action = args.remove === true ? 'delete_essence_msg' : 'set_essence_msg'
          return { success: true, data: await ctx.call(action, { message_id: asId(args.message_id) }) }
        },
      },
      {
        name: 'qq_group_honor',
        description: '群荣誉（龙王、群聊之火等）。',
        parameters: {
          group_id: { type: 'string', required: true },
          type: { type: 'string', description: 'talkative / performer / legend / emotion / all，默认 all' },
          actor: { type: 'string' },
        },
        async execute(args) {
          return {
            success: true,
            data: await ctx.call('get_group_honor_info', {
              group_id: asId(args.group_id),
              type: String(args.type ?? 'all'),
            }),
          }
        },
      },
      {
        name: 'qq_handle_request',
        description: '处理加群 / 加好友申请。flag 来自收到的 request 事件。',
        parameters: {
          flag: { type: 'string', required: true, description: '请求 flag' },
          approve: { type: 'boolean', description: 'true 同意，false 拒绝' },
          group_id: { type: 'string', description: '加群申请时填群号' },
          reason: { type: 'string', description: '拒绝理由，可空' },
          actor: { type: 'string' },
        },
        async execute(args) {
          const approve = args.approve !== false
          if (args.group_id) {
            return {
              success: true,
              data: await ctx.call('set_group_add_request', {
                flag: String(args.flag),
                sub_type: 'invite',
                approve,
                reason: String(args.reason ?? ''),
              }),
            }
          }
          return {
            success: true,
            data: await ctx.call('set_friend_add_request', {
              flag: String(args.flag),
              approve,
              remark: String(args.reason ?? ''),
            }),
          }
        },
      },
    ]
  },
})
