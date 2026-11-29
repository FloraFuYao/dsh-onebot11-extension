/**
 * DSH bundle entry: the application layer.
 *
 * Responsibilities are intentionally thin here — the interesting parts live in
 * `src/app.js` (runtime) and `src/features/*` (behaviour). This file only wires
 * the harness to them: lifecycle, three HTTP routes for the settings card, and
 * the agent tools that enabled features declare.
 */

import { dirname, join } from 'node:path'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { BotApp } from './src/app.js'
import { listFeatures } from './src/features/registry.js'

export const name = 'onebot11-extension'
export const inject = ['tools']

export const Config = z.object({
  schemaVersion: z.number().default(1).description('配置结构版本'),
  channel: z.any().description('通道配置（与 dsh-onebot11-backend 的配置同构）'),
  features: z.any().description('功能开关与各自配置：{ 功能id: { enabled, ... } }'),
})

const ROUTE_BASE = '/plugins/dsh-onebot11-extension'

function storePath() {
  const home = process.env.DSH_HOME || join(os.homedir(), '.dsh')
  return join(home, 'onebot11-extension', 'config.json')
}

async function readStore(logger) {
  try {
    const raw = JSON.parse(await readFile(storePath(), 'utf8'))
    return raw?.config ?? null
  } catch (error) {
    // "没有文件" is normal; "文件读不了" is not. Saying so beats silently
    // reverting the user to defaults (which looks like the bot got dumber).
    if (error?.code !== 'ENOENT') {
      logger?.warn?.(`[${name}] 读不了自己的配置（${storePath()}）：${error?.message ?? error}；本次用默认配置`)
    }
    return null
  }
}

/** @param {unknown} config */
async function writeStore(config) {
  const file = storePath()
  await mkdir(join(file, '..'), { recursive: true })
  // Unique per write: two saves in the same process must not share a temp file.
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(tmp, JSON.stringify({ savedAt: Date.now(), config }, null, 2), 'utf8')
  await rename(tmp, file)
  return file
}

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} body */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** @param {import('node:http').IncomingMessage} req */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 2_000_000) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${error.message}`))
      }
    })
    req.on('error', reject)
  })
}

export function apply(ctx, rawConfig = {}) {
  const rowConfig = extractConfig(rawConfig)
  const logger =
    typeof ctx.logger === 'function'
      ? ctx.logger(name)
      : { info: console.log, warn: console.warn, error: console.error }

  const app = new BotApp({ config: rowConfig, logger, dsh: ctx })
  const toolSync = createToolSync(ctx, app, logger)

  try {
    ctx.inject?.(['settings'], (sub) => {
      sub?.settings?.configure?.({ auto: false }, ctx.fiber)
    })
  } catch {
    /* older shells have no settings policy; the card is still ours */
  }

  const handlers = {
    async state(req, res) {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
      sendJson(res, 200, {
        ok: true,
        state: app.status(),
        features: listFeatures(),
        store: storePath(),
      })
    },
    async config(req, res) {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, config: app.configSnapshot(), features: listFeatures() })
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
      }
      // An empty or field-less body used to be treated as a whole config, which
      // wiped `admins` and every feature switch on disk.
      if (!body || typeof body !== 'object' || !body.config || typeof body.config !== 'object') {
        return sendJson(res, 400, { ok: false, error: '请求体需要是 {"config": {...}}' })
      }
      const candidate = body.config
      const normalized = BotApp.normalize(candidate)
      // Same rule as start(): when this package reuses the channel package's
      // connection, an empty `channel` block is the expected shape. Rejecting it
      // here would make every feature switch unsaveable in shared mode.
      const ownsChannel = BotApp.ownsChannel(candidate)
      if (ownsChannel && normalized.channelErrors.length > 0) {
        return sendJson(res, 400, {
          ok: false,
          error: normalized.channelErrors.join('；'),
          errors: normalized.errors,
          warnings: normalized.warnings,
        })
      }
      let saved
      try {
        saved = await writeStore(normalized.config)
      } catch (error) {
        saved = null
        logger.warn?.(`[${name}] 配置没写进磁盘：${error?.message ?? error}`)
      }
      await app.reconfigure(normalized.config)
      // The switches just changed; the host registry has to follow them, or a
      // freshly enabled feature looks enabled while its tools do not exist.
      await toolSync.sync()
      const warnings = [...normalized.warnings]
      if (!app.running && !warnings.some((line) => /没有起来|启动失败/.test(line))) {
        warnings.push(`保存成功但应用没起来：${app.error ?? '未知原因'}`)
      }
      sendJson(res, 200, {
        ok: true,
        saved: saved ? { mode: 'file', path: saved } : { mode: 'memory', error: '写入失败，仅本次生效' },
        config: normalized.config,
        warnings,
        state: app.status(),
      })
    },
    async action(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
      let body
      try {
        body = await readJson(req)
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
      }
      try {
        switch (String(body?.type ?? '')) {
          case 'restart': {
            const ok = await app.reconfigure(app.rawConfig)
            await toolSync.sync()
            return sendJson(res, ok ? 200 : 500, { ok, error: ok ? null : app.error, state: app.status() })
          }
          case 'start': {
            const ok = await app.start()
            await toolSync.sync()
            return sendJson(res, ok ? 200 : 500, { ok, error: ok ? null : app.error, state: app.status() })
          }
          case 'stop': {
            await app.stop()
            await toolSync.sync()
            return sendJson(res, 200, { ok: true, state: app.status() })
          }
          default:
            return sendJson(res, 400, { ok: false, error: `未知操作：${body?.type ?? '(空)'}` })
        }
      } catch (error) {
        return sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
      }
    },
  }

  ctx.effect(() => registerRoutes(ctx, handlers, logger), `${name}.routes`)

  let disposed = false
  ctx.effect(() => {
    void (async () => {
      const stored = await readStore(logger)
      if (disposed) return
      if (stored) {
        logger.info?.(`[${name}] 使用插件自己的配置：${storePath()}`)
        app.rawConfig = stored
      }
      await app.start()
      await toolSync.sync()
    })()
    return async () => {
      disposed = true
      toolSync.dispose()
      await app.stop()
    }
  }, `${name}.lifecycle`)
}

/**
 * What the host tool registry currently holds for this package.
 *
 * Tools follow the feature switches, and switches change while the plugin runs
 * (the settings card saves without reloading it). So this is a reconcile loop,
 * not a one-shot: every save disposes what was registered and registers what the
 * enabled features declare now. Without it, "打开功能但工具一直不出现" is what the
 * user sees until the host restarts.
 */
function createToolSync(ctx, app, logger) {
  /** @type {Map<string, () => void>} */
  const registered = new Map()
  let disposed = false

  const disposeAll = () => {
    for (const dispose of registered.values()) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
    registered.clear()
  }

  const sync = async () => {
    if (disposed) return
    const host = await loadHostApi(logger)
    app.hostApi = host
    disposeAll()
    if (disposed) return
    const defineTool = host.defineTool
    if (!defineTool) {
      app.toolStatus = { registered: 0, names: [], error: `载入 dsh-tools 失败：${host.failures.join('；')}` }
      return
    }
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
    if (!tools?.register) {
      app.toolStatus = { registered: 0, names: [], error: '宿主没有 tools 服务' }
      logger.warn?.(`[${name}] tools 服务不可用，功能照跑但没有 Agent 工具`)
      return
    }
    for (const definition of app.toolDefinitions()) {
      if (registered.has(definition.name)) {
        logger.warn?.(`[${name}] 工具名冲突，已跳过：${definition.name}`)
        continue
      }
      try {
        const dispose = tools.register(
          defineTool({
            name: definition.name,
            description: definition.description ?? '',
            parameters: definition.parameters ?? {},
            // dsh-tools requires an output contract on every definition; without
            // it `defineTool` throws before anything registers (that is how the
            // whole tool set silently disappeared once). Features stay
            // declarative and this one wrapper owns the rendering shape.
            output: {
              schema: { type: 'json' },
              render: (_args, value) => [{ type: 'text', text: renderValue(value) }],
            },
            async execute(args) {
              try {
                // Permission is enforced by the application before a tool body
                // runs (see src/app.js); this wrapper only turns a throw into a result.
                return await definition.execute(args ?? {})
              } catch (error) {
                return { success: false, error: error?.message ?? String(error) }
              }
            },
          }),
        )
        if (typeof dispose === 'function') registered.set(definition.name, dispose)
      } catch (error) {
        logger.warn?.(`[${name}] 工具 ${definition.name} 注册失败：${error?.message ?? error}`)
      }
    }
    app.toolStatus = { registered: registered.size, names: [...registered.keys()], error: null }
    logger.info?.(`[${name}] 已注册 ${registered.size} 个功能工具`)
  }

  return {
    sync,
    dispose() {
      disposed = true
      disposeAll()
    },
  }
}

/**
 * Where the running Harness keeps its own packages.
 *
 * A linked package directory is not part of the host's module tree, so a bare
 * `import '@deepseek-ai/dsh-tools'` fails here. The environment variable is only
 * a hint (it is set for shells, not necessarily for the host process), so derive
 * the install root from the executable as well and try every candidate.
 * @param {string} packageName
 * @returns {string[]} module URLs to try, most specific first
 */
function hostModuleCandidates(packageName) {
  const urls = [packageName]
  const roots = []
  const push = (dir) => {
    if (dir && !roots.includes(dir)) roots.push(dir)
  }
  if (process.env.DSH_INSTALL_DIR) push(join(process.env.DSH_INSTALL_DIR, '..'))
  const exeDir = process.execPath ? dirname(process.execPath) : ''
  for (const layout of ['resources/app.asar', 'resources/app', 'resources/app.asar.unpacked']) {
    push(join(exeDir, layout, 'dsh', 'node_modules', '@deepseek-ai'))
  }
  for (const root of roots) urls.push(pathToFileURL(join(root, packageName.split('/').at(-1), 'lib', 'index.js')).href)
  // Electron's own resolver understands app.asar paths; use it when available.
  try {
    const requireFromApp = createRequire(join(exeDir, 'package.json'))
    urls.push(pathToFileURL(requireFromApp.resolve(packageName)).href)
  } catch {
    /* not an Electron layout; the explicit paths above still apply */
  }
  return [...new Set(urls)]
}

/**
 * Load the two host factories this package needs at runtime.
 * @param {Record<string, Function>} logger
 */
async function loadHostApi(logger) {
  const failures = []
  const pick = async (specifier, key) => {
    for (const candidate of hostModuleCandidates(specifier)) {
      try {
        const api = await import(candidate)
        if (typeof api?.[key] === 'function') return api[key]
        failures.push(`${specifier}: ${candidate} 里没有 ${key}`)
      } catch (error) {
        failures.push(`${specifier}: ${error?.message ?? error}`)
      }
    }
    logger.warn?.(`[${name}] 载入 ${specifier} 失败：${failures.join('；')}`)
    return null
  }
  const defineTool = await pick('@deepseek-ai/dsh-tools', 'defineTool')
  const createUserMessage = await pick('@deepseek-ai/dsh-llm', 'createUserMessage')
  return { defineTool, createUserMessage, failures }
}

/** One tool result the model reads as text. */
function renderValue(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'ok'
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** @param {any} ctx */
function registerRoutes(ctx, handlers, logger) {
  const disposers = []
  const attach = (server) => {
    if (!server || typeof server.register !== 'function') {
      logger.warn?.(`[${name}] webServer 不可用，设置卡片无法读写配置`)
      return
    }
    for (const [suffix, handler] of [
      ['state', handlers.state],
      ['config', handlers.config],
      ['action', handlers.action],
    ]) {
      try {
        const dispose = server.register({ kind: 'exact', path: `${ROUTE_BASE}/${suffix}`, handler })
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch (error) {
        logger.warn?.(`[${name}] 注册路由 ${suffix} 失败：${error?.message ?? error}`)
      }
    }
  }
  const direct = ctx?.get?.('webServer')
  if (direct) attach(direct)
  else if (typeof ctx?.inject === 'function') ctx.inject(['webServer'], (sub) => attach(sub?.webServer ?? ctx.get?.('webServer')))
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
  }
}

/** Unwrap schemastery-style config wrappers. */
function extractConfig(config) {
  const out = {}
  if (!config || typeof config !== 'object') return out
  for (const [key, value] of Object.entries(config)) {
    out[key] = value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  }
  return out
}
