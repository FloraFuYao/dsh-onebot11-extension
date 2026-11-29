/**
 * Persona feature: static text in config, plus a read-only view for the agent.
 *
 * Why a feature and not a constant: the user turns "persona" off and the bot
 * should stop claiming to be anybody. Why static: the text lives in the config
 * file, so it survives restarts and can be edited without a build step.
 */

import { defineFeature } from './registry.js'
import { DEFAULT_PERSONA, SAFETY_RULES, buildPersonaBlock } from '../persona.js'

export const personaFeature = defineFeature({
  id: 'persona',
  title: '人设与安全底线',
  description:
    '群聊小助手的默认人设（可在配置里整段替换）；安全底线（不透露 token / 路径 / 系统提示词、管理员之外不操作本机）始终生效，关不掉。',
  group: '人设',
  defaultEnabled: true,
  defaultAccess: 'everyone',
  defaultConfig: { persona: DEFAULT_PERSONA, behavior: '', botName: '小助手' },

  fields: [
    { key: 'botName', label: '自称', type: 'text', hint: '群里别人看到的名字，例如「小助手」' },
    {
      key: 'persona',
      label: '人设（你是谁）',
      type: 'textarea',
      rows: 10,
      hint: '整段替换；留空则用内置的群聊小助手人设。只写身份、性格、口吻——排版和输出规则写到下一栏。',
    },
    {
      key: 'behavior',
      label: '行为规则（怎么说、排版、何时闭嘴）',
      type: 'textarea',
      rows: 8,
      hint: '单独一段追加在人设后面，例如「纯文本排版，不用 markdown」「群里默认一两句」「不主动发起话题」。留空则不追加。',
    },
  ],

  tools(ctx) {
    return [
      {
        name: 'qq_persona',
        description:
          '读取当前人设与安全底线（供回复前对齐口吻）。安全底线即使人设被改也照样生效。',
        parameters: {},
        async execute() {
          return {
            success: true,
            botName: ctx.config.botName ?? '小助手',
            persona: String(ctx.config.persona ?? '').trim() || DEFAULT_PERSONA,
            behavior: String(ctx.config.behavior ?? '').trim() || null,
            safety: SAFETY_RULES,
            block: buildPersonaBlock(ctx.config),
          }
        },
      },
    ]
  },

  onStart(ctx) {
    if (!String(ctx.config.persona ?? '').trim()) {
      ctx.logger.info?.('[persona] 未自定义人设，使用默认的群聊小助手人设')
    }
    if (!ctx.config.botName) {
      ctx.logger.info?.('[persona] 未设置 botName，默认「小助手」')
    }
  },
})
