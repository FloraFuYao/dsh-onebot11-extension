/**
 * Keyword replies: the smallest useful event-driven feature.
 *
 * It shows the second half of the feature contract (`onEvent`) and one hard rule
 * from docs/GUIDE.md: anything that speaks on its own needs a cooldown, or one
 * busy minute turns into a spam incident.
 */

import { defineFeature } from './registry.js'

export const keywordReplyFeature = defineFeature({
  id: 'keyword-reply',
  title: '关键词自动回复',
  description:
    '命中关键词就回一句话（例如“在吗” → “在的，需要什么”）。带冷却与每群限流，默认关闭；规则在设置页里加，不写代码。',
  group: '自动化',
  defaultEnabled: false,
  defaultAccess: 'everyone',
  defaultConfig: {
    rules: [
      { match: '在吗', reply: '在的，需要什么？' },
      { match: '帮助', reply: '有问题直接说，我先看看能不能办。' },
    ],
    cooldownSeconds: 30,
    maxPerGroupMinute: 3,
  },

  fields: [
    {
      key: 'rules',
      label: '关键词规则',
      type: 'recordList',
      addLabel: '添加规则',
      hint: '命中任意一个词就回一句；同一个词在冷却内不会重复回',
      itemFields: [
        { key: 'match', label: '命中词', type: 'text', placeholder: '在吗' },
        { key: 'reply', label: '回复', type: 'text', placeholder: '在的，需要什么？' },
      ],
    },
    { key: 'cooldownSeconds', label: '冷却（秒）', type: 'number', min: 0, hint: '同一条规则在群里多久内只回一次' },
    { key: 'maxPerGroupMinute', label: '每群每分钟上限', type: 'number', min: 1, hint: '防止一次刷屏把规则全触发' },
  ],

  onEvent(ctx, event) {
    if (event?.post_type !== 'message') return
    if (event.message_type !== 'group') return
    // Never answer the bot's own message: a rule whose reply contains its own
    // trigger would otherwise loop on itself every cooldown.
    const selfId = String(event.self_id ?? '')
    if (selfId && String(event.user_id ?? '') === selfId) return

    const rules = Array.isArray(ctx.config.rules) ? ctx.config.rules : []
    if (rules.length === 0) return
    const text = String(event.raw_message ?? '').trim()
    if (!text) return

    const rule = rules.find((entry) => entry?.match && text.includes(String(entry.match)))
    if (!rule) return

    const now = Date.now()
    const cooldownMs = Math.max(0, Number(ctx.config.cooldownSeconds ?? 30)) * 1000
    const key = `${event.group_id}:${rule.match}`
    const last = ctx.state?.get?.(key) ?? 0
    if (cooldownMs > 0 && now - last < cooldownMs) return

    const minuteKey = `minute:${event.group_id}`
    const hits = (ctx.state?.get?.(minuteKey) ?? []).filter((stamp) => now - stamp < 60_000)
    if (hits.length >= Math.max(1, Number(ctx.config.maxPerGroupMinute ?? 3))) return

    ctx.state?.set?.(key, now)
    ctx.state?.set?.(minuteKey, [...hits, now])

    void ctx
      .call('send_group_msg', {
        group_id: event.group_id,
        message: [{ type: 'text', data: { text: String(rule.reply) } }],
      })
      .catch((error) => ctx.logger.warn?.(`[keyword-reply] 发送失败：${error?.message ?? error}`))
  },
})
