# 准则（给写功能的人）

这份文档面向**要加功能的人**。读完你应该能：知道这层到哪里为止、一个功能长什么样、怎么加、怎么测、什么不能做。

> **本文与人设模板都不含任何具体机器信息**（账号、群号、token、路径一概没有）。
> 人设是配置里的一段静态文本，玩法属于部署方；本包只提供写它们的位置和例子。

包一说 OneBot 11，包二说"人"：会话、人设、工具、功能开关。**包二不实现协议，也不替第三方玩法背书。**

---

## 0. 边界（先读这一节）

| | 包一 `dsh-onebot11-backend` | 包二 `dsh-onebot11-extension`（本包） |
|---|---|---|
| 职责 | 连接、后端切换、能力表、action 转发 | 功能开关、工具、事件处理、人设/会话的挂载点 |
| 依赖方向 | 不依赖包二 | **必须**依赖包一 |
| 知道的协议 | OneBot 11 | 只知道包一给的 `call(action, params)` |

三条推论：

1. **不要在本包里写 WebSocket / HTTP 直连协议端**。要新能力，先看包一有没有对应 action；没有就是 `UnsupportedActionError`，那是**正确结果**，不需要兜底假装成功。
2. **不要在本包里写死群号、QQ 号、token、本机路径**。这些进配置，配置进设置页。
3. **功能可以关**。关掉 = 不注册工具、不收事件、不建定时器。做不到这三条的功能，不该做成功能。

## 0.1 默认人设与安全底线

- 人设：`features.persona.persona`，**静态文本**（存配置、可 diff、重启不丢）。默认为"群聊小助手"：简短、直接、答不上来就说不知道。
- 安全底线：`src/persona.js` 的 `SAFETY_RULES`，**不可配置、不可被"关掉人设"绕过**。第一条是"绝不透露任何令牌、密钥、密码、连接地址、配置文件内容、本机路径"。
- 想改人设 → 改配置文本；想加硬规则 → 改 `SAFETY_RULES`（那是代码，要过 review）。

---

## 1. 一个功能长什么样

功能就是 `src/features/<id>.js` 里的一个对象：

```js
import { defineFeature } from './registry.js'

export const myFeature = defineFeature({
  id: 'my-feature',                // 也是配置里的开关名，别改
  title: '给用户看的名字',
  description: '一句话说清它做什么、需要什么',

  defaultEnabled: false,           // 会发东西/花额度/依赖外部服务的，默认关
  defaultConfig: { endpoint: '' }, // 用户级配置的默认值

  // 启用时注册的工具（返回 dsh 工具定义数组，可空）
  tools(ctx) {
    return [{
      name: 'my_tool',
      description: '模型看得到的话，写清前置条件和失败行为',
      parameters: { qq: { type: 'string', required: true, description: '目标 QQ 号' } },
      async execute(args) {
        return ctx.call('send_private_msg', { user_id: args.qq, message: 'hi' })
      },
    }]
  },

  // 收到通道事件（message / notice / request / meta_event）
  onEvent(ctx, event) {},

  onStart(ctx) {},   // 可选：建定时器、预热缓存（记得在 onStop 清掉）
  onStop(ctx) {},    // 可选
})
```

`ctx` 给你这些（也只给这些）：

| 字段 | 说明 |
|---|---|
| `ctx.id` | 功能 id |
| `ctx.config` | 这个功能的配置（`defaultConfig` + 用户在设置页填的） |
| `ctx.call(action, params)` | 走通道的 action，返回 `data`；不支持则抛错 |
| `ctx.callRaw(action, params)` | 同上，返回 `{status, retcode, data, wording}` |
| `ctx.status()` | 通道状态：当前后端、各后端是否连上 |
| `ctx.state` | 这个功能自己的 `Map`（冷却、计数），功能重启即清空 |
| `ctx.logger` | `info` / `warn` / `error` |

注册：在 `src/features/index.js` 的 `builtinFeatures` 里加一行。**本包其它地方没有功能 id 的硬编码**，所以关掉一个功能就是别再注册它。

## 1.1 表单字段（`fields`）——别让用户去写 JSON

功能自己声明要哪些控件，设置页照着渲染。加一个字段就是加一行数据，**不需要写前端代码**：

```js
fields: [
  { key: 'botName', label: '自称', type: 'text' },
  { key: 'persona', label: '人设文本', type: 'textarea', rows: 10, hint: '整段替换；留空用默认人设' },
  { key: 'cooldownSeconds', label: '冷却（秒）', type: 'number', min: 0 },
  { key: 'enabledHint', label: '某个开关', type: 'boolean' },
  { key: 'token', label: '访问令牌', type: 'secret', hint: '留空表示不带 Authorization' },
  { key: 'admins', label: '管理员 QQ', type: 'stringList', placeholder: 'QQ 号', addLabel: '添加管理员' },
  {
    key: 'rules',
    label: '关键词规则',
    type: 'recordList',
    addLabel: '添加规则',
    itemFields: [
      { key: 'match', label: '命中词', type: 'text' },
      { key: 'reply', label: '回复', type: 'text' },
    ],
  },
]
```

| type | 渲染成 | 说明 |
|---|---|---|
| `text` | 单行输入 | |
| `textarea` | 多行文本（正文用无衬线，`rows` 可调） | 人设这类长文本用它 |
| `number` | 数字输入 | `min` / `max` 生效 |
| `boolean` | 开关 | 存的是布尔 |
| `secret` | 密码框 | 值仍存在本地配置里；界面不明文显示 |
| `stringList` | 一组输入 + 每行「删除」+「＋ 添加」 | QQ 号、别名这类用它 |
| `recordList` | 每个条目一张小卡，`itemFields` 决定子字段 | 关键词规则这类用它 |

规则：

1. `type` 只用上表里的；新控件类型要先加进 `client.js` 的 `FieldControl`，再在这里登记。
2. `hint` 写"为什么"和"留空会怎样"，别写"请输入"。
3. 每个字段都要有 `defaultConfig` 里的默认值，否则第一次渲染是空的。
4. **不要为了一个字段去做专门的前端组件**：字段是数据，页面是通用渲染器。
5. 表单盖不住的（嵌套结构、迁移期字段）仍可用每张卡下面的「高级：整段 JSON」，但那是后门，不是主路。

---

## 2. 加一个功能：五步

1. 新建 `src/features/<id>.js`，照上面的形状写；`id` 用短横线小写。
2. 在 `src/features/index.js` 注册，写进 `builtinFeatures`。
3. 加测试：`test/<id>.test.js`——用 `FakeBackend`（包一提供）造后端，不连真 QQ。
4. 在 `README.md` 的功能表里加一行（名字、默认开关、依赖什么）。
5. 如果它改变了"用户能做什么"，在本文件第 6 节补一条说明。

---

## 3. 例子一：点赞（后端支持时）

```js
tools(ctx) {
  return [{
    name: 'qq_like',
    description: '给名片点赞',
    parameters: {
      user_id: { type: 'string', required: true },
      actor: { type: 'string', description: '发起人，用于管理员校验' },
    },
    async execute(args) {
      if (!(ctx.config.admins ?? []).includes(String(args.actor))) throw new Error('不可以。')
      return ctx.call('ext.like_user', { user_id: args.user_id, times: 1 })
    },
  }]
}
```

`ext.like_user` 是包一的**规范扩展名**，适配器负责翻成各家真实名字（NapCat 是 `send_like`；LLOneBot 没有，会直接抛 `UnsupportedActionError`）。你在功能里永远写规范名。

## 4. 例子二：点赞（后端不支持，走你自己的反向代理）

这就是"**怎么用反向代理实现点赞**"的标准写法——**功能自己发 HTTP，包一不参与**：

```js
async execute(args) {
  const endpoint = ctx.config.endpoint
  if (!endpoint) throw new Error('没配置 endpoint')
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ctx.config.token ? { authorization: `Bearer ${ctx.config.token}` } : {}) },
    body: JSON.stringify({ qq: args.user_id, times: 1 }),
  })
  if (!response.ok) throw new Error(`外部服务 ${response.status}`)   // 别粉饰
  return { success: true, data: await response.json().catch(() => null) }
}
```

要点：

- endpoint / token **进配置**，不进代码；
- 外部服务失败就**抛错**，不要 return 一个假的 success；
- 这类功能 `defaultEnabled: false`——它依赖用户自己的基础设施；
- 本包已内置一个同形状的示例：`src/features/like-proxy.js`（`like-proxy`，默认关）。

## 5. 例子三：把入站消息接成 DSH 会话

**本包已经写好了这一层：`src/features/chat.js`（功能 `chat`，默认关）。** 它可以直接当模板读：

| 它做了什么 | 看哪里 |
|---|---|
| 判断该不该理（私聊 / @ / 叫名字 / 关键词四个开关） | `decideReply()` |
| 每个 peer 一个会话 id、会话标题 | `peerOf()` / `titleOf()` |
| 冷却、把"没接的话"攒成上下文 | `passCooldown()` / `ambientOf()` |
| 恢复优先、建会话、钉标题、登记工作区 | `createAgent()` |
| 把消息投进会话 | `onEvent()` 里的 `agent.followup(createUserMessage(...))` |
| **在这个 agent 作用域里挂发消息工具** | `composeAgent()` |
| 长回复按上限拆条、引用回复 | `sendToPeer()` / `splitText()` |

三条关键约定，自己写同类功能时别绕开：

1. **回复由模型自己发**，不要在 `onEvent` 里捕获模型输出再转发。做法是 `composeAgent()` 里用
   `agentCtx.tools.register(defineTool(...))` 把工具挂到那个 agent 的作用域上——工具自己知道
   当前 peer 是谁，模型只负责"说什么"。
2. **会话的 cwd 是机器人自己的 workspace**（默认 `<DSH_HOME>/onebot11-qq/workspace`），不是操作者的当前目录。
3. **宿主上下文只通过 `ctx.dsh` 拿**（`ctx.dsh.get('agents')` / `'sessionTitle'` / `'workspaceRegistry'`），
   不要 import 宿主的包，也不要把它存成模块级变量。

下面是给"要接但不想用 chat"的人看的原始挂载点：

```js
onEvent(ctx, event) {
  if (event.post_type !== 'message') return
  const peer = event.message_type === 'group' ? `group_${event.group_id}` : `user_${event.user_id}`
  // 这里做你的事：
  //   1. 判断要不要理（@、昵称、前缀、概率、冷却）
  //   2. 用 DSH 的会话 API 把这条消息投进去
  //   3. 把回复用 ctx.call('send_group_msg' / 'send_private_msg', ...) 发出去
}
```

为什么仍然留成"功能"而不是写死在应用里：不同人对"理不理、怎么回、记不记得"的要求完全不一样（这也是本包和桥接插件最大的差别）。你要的就三条：事件已按 OneBot 11 规整好、发消息有现成 action、开关能单独关掉。

---

## 6. 硬规则（评审会盯这几条）

| 规则 | 为什么 |
|---|---|
| **管理员校验只在一个函数里做**，每个工具都调它 | 散落各处的 `if (isAdmin)` 迟早漏一个 |
| **不可撤回的操作要二次确认**（点赞、发动态、禁言、退群） | 出错没有 undo |
| **失败要如实抛出/转述**，不许 `return {success:true}` 兜底 | 上层和用户都要能看出真假 |
| **限流或幂等**：会对外发请求的功能要有冷却或去重 | 一次 bug 会变成刷屏/封号 |
| **凭据不进仓库、不进日志** | `token` 只从配置读，打印时打码 |
| **默认关**：发东西、花额度、依赖外部服务的 | 装上不等于打开 |
| **不写第三方玩法到本包** | 那是你的部署细节；本包只提供写它的位置和例子 |
| **测试不依赖真 QQ** | 用包一的 `FakeBackend`，`npm test` 秒级跑完 |

---

## 7. 发布前

- `npm test` 全绿；
- `README.md` 的功能表与实际注册的一致（别写了没实现，也别实现了没写）；
- 包一的版本要求写进 `dependencies`（本仓库现在是 `file:` 方便本地联调，发布时改成版本号）；
- 不包含任何账号、群号、token、本机路径。
