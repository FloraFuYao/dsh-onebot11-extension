/**
 * The application runtime.
 *
 * It owns exactly one thing: the channel. Everything else — sessions, persona,
 * features — hangs off the events and actions the channel already exposes.
 *
 * Dependency direction is deliberate and one-way:
 *
 *     dsh-onebot11-extension  ──uses──▶  dsh-onebot11-backend  ──▶  protocol backend
 *
 * The app never talks to a protocol backend by itself, and the channel never
 * knows what a session or a feature is. That is what lets a fork replace either
 * half without rewriting the other.
 */

import { BackendPool, DEFAULT_CONFIG, listAdapters, normalizeConfig } from 'dsh-onebot11-backend'
import { builtinFeatures } from './features/index.js'
import { getFeature, listFeatures, resolveSwitches } from './features/registry.js'

export { DEFAULT_CONFIG, normalizeConfig, listAdapters, listFeatures }

export class BotApp {
  /**
   * Serializes start/stop/reconfigure. Two overlapping starts would leave the
   * first channel subscribed but unreferenced, so every event is handled twice.
   * @type {Promise<void>}
   */
  #ops = Promise.resolve()

  /**
   * @param {{config: unknown, logger?: Record<string, Function>, dsh?: any}} options
   */
  constructor(options) {
    this.rawConfig = options.config
    this.logger = options.logger ?? {}
    /**
     * The host Cordis context. Features never reach for it on their own: it is
     * handed to them as `ctx.dsh` so "this feature talks to the runtime" stays a
     * visible dependency instead of a global lookup hidden in a feature file.
     * It is `null` in tests that only exercise the channel.
     * @type {any}
     */
    this.dsh = options.dsh ?? null
    /**
     * Host factories loaded once by the bundle entry (`defineTool`,
     * `createUserMessage`). Features read them through `ctx.defineTool` /
     * `ctx.createUserMessage`, which stay `null` until the load finishes.
     * @type {{defineTool?: Function, createUserMessage?: Function}}
     */
    this.hostApi = { defineTool: null, createUserMessage: null }
    /**
     * What actually reached the host tool registry. Reported on the settings
     * card so "功能开着但工具没出现" has a visible reason instead of silence.
     * @type {{registered: number, names: string[], error: string|null}}
     */
    this.toolStatus = { registered: 0, names: [], error: null }
    /** @type {{pool: import('dsh-onebot11-backend').BackendPool, stop: () => Promise<void>} | null} */
    this.channel = null
    this.config = null
    this.errors = []
    this.warnings = []
    /** Features whose own start/tool declaration threw; they are not in `active`. */
    this.failed = new Map()
    this.error = null
    /** @type {Map<string, {ctx: any, tools: any[]}>} */
    this.active = new Map()
    this.startedAt = null
    /** @type {NodeJS.Timeout | null} */
    this.retryTimer = null
    this.closed = false
  }

  get running() {
    return this.channel !== null
  }

  /**
   * Normalize `{channel, features}` without starting anything. Useful for the
   * settings card and for tests.
   * @param {unknown} raw
   */
  static normalize(raw) {
    const source = raw && typeof raw === 'object' ? raw : {}
    const channel = normalizeConfig(source.channel ?? {})
    const features = resolveSwitches(source.features ?? {})
    const errors = [...channel.errors]
    const warnings = [...channel.warnings]
    if (features.unknown.length > 0) {
      warnings.push(`未知的功能 id 被忽略：${features.unknown.join(', ')}`)
    }
    return {
      config: {
        schemaVersion: 1,
        channel: channel.config,
        // One admin list for the whole app: features refer to it instead of
        // each keeping its own copy (which is how two lists drift apart).
        admins: Array.isArray(source.admins) ? source.admins.map((qq) => String(qq).trim()).filter(Boolean) : [],
        features: source.features ?? {},
      },
      channelErrors: channel.errors,
      errors,
      warnings,
      features,
    }
  }

  /**
   * Does this config intend to own the connection, or to reuse the channel
   * package's? Shared mode is the default and expects an empty `channel` block,
   * so "backends 不能为空" is only an error when this package owns the channel.
   * The settings route and `start()` must agree on this, hence one helper.
   * @param {unknown} raw
   */
  static ownsChannel(raw) {
    const source = raw && typeof raw === 'object' ? raw : {}
    const channel = source.channel && typeof source.channel === 'object' ? source.channel : {}
    const explicitBackends = Array.isArray(channel.backends) && channel.backends.length > 0
    return String(channel.mode ?? '') === 'own' || explicitBackends
  }

  /**
   * Start (or restart) the application.
   *
   * Serialized: saving the settings while a restart is in flight used to build
   * two channels, and the first one leaked its event subscription — every QQ
   * message then woke the bot twice.
   */
  async start() {
    return this.#serial(() => this.#startNow())
  }

  async stop() {
    return this.#serial(() => this.#stopNow())
  }

  /** @param {() => Promise<any>} run */
  #serial(run) {
    const next = this.#ops.then(run, run)
    this.#ops = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async #startNow() {
    await this.#stopNow()
    this.closed = false
    const shared = this.#sharedLayer()
    // Preference: reuse the channel package's live connection unless this config
    // brings its own backends or says `mode: "own"`. Reusing is what keeps the
    // user from entering the same backend twice, and it leaves a manual switch
    // made in the channel card authoritative.
    const useShared = Boolean(shared) && !BotApp.ownsChannel(this.rawConfig)

    const normalized = BotApp.normalize(this.rawConfig)
    this.config = normalized.config
    // Channel-shape errors only matter when this package owns the connection. In
    // shared mode an empty `channel` is the *expected* config, so reporting
    // "至少需要一个后端" there would be misleading.
    this.errors = useShared ? [] : normalized.errors
    this.warnings = normalized.warnings
    this.error = null

    if (!useShared) {
      // The channel package publishes the layer before its runtime is ready. Do
      // not treat that window as "this package has no backend": wait and retry.
      const layerPublished = typeof globalThis[Symbol.for('dsh-onebot11.layer')]?.call === 'function'
      if (layerPublished && !BotApp.ownsChannel(this.rawConfig)) {
        this.logger.info?.('[app] OneBot 兼容层正在启动，稍后重试')
        this.#scheduleRetry()
        return false
      }
      // This package builds a plain pool: it does not run the channel package's
      // discovery. So when it owns the connection, an explicit backend list is
      // mandatory — an empty list would start a pool that can never answer.
      const explicit = Array.isArray(this.rawConfig?.channel?.backends) ? this.rawConfig.channel.backends.length : 0
      const channelErrors = [
        ...(explicit === 0 ? ['至少需要一个后端（自己建连时不会自动发现本机协议端）'] : []),
        ...normalized.channelErrors,
      ]
      if (channelErrors.length > 0) {
        this.error = channelErrors.join('；')
        this.logger.warn?.(`[app] 通道配置不可用：${this.error}`)
        // The channel package may just not have started yet (bundle reload order
        // is not ours to control). Try again shortly instead of staying dead.
        this.#scheduleRetry()
        return false
      }
    }

    try {
      /** @type {null | (() => void)} */
      let offSharedEvents = null
      if (useShared) {
        // Resolve the layer on every use: the channel package republishes a new
        // object when it restarts (config save), and a captured reference would
        // keep reporting the stopped runtime as "no available backend".
        const resolveLayer = () => {
          const api = globalThis[Symbol.for('dsh-onebot11.layer')]
          return api && typeof api.call === 'function' ? api : null
        }
        let subscribedLayer = null
        let sharedListener = null
        const subscribe = (target) => {
          if (!target || typeof target.onEvent !== 'function') return
          try {
            offSharedEvents?.()
          } catch {
            /* old layer already gone */
          }
          try {
            const off = target.onEvent(sharedListener)
            offSharedEvents = typeof off === 'function' ? off : null
            subscribedLayer = target
          } catch (error) {
            this.logger.warn?.(`[app] 订阅通道事件失败：${error?.message ?? error}`)
          }
        }
        const rebind = setInterval(() => {
          const current = resolveLayer()
          if (current && current !== subscribedLayer) subscribe(current)
        }, 2_000)
        rebind.unref?.()

        this.channel = {
          source: 'shared',
          call: (action, params) => {
            const layer = resolveLayer()
            if (!layer) throw new Error('OneBot 兼容层未运行')
            return layer.call(action, params)
          },
          callRaw: (action, params) => {
            const layer = resolveLayer()
            if (!layer) throw new Error('OneBot 兼容层未运行')
            return layer.callRaw(action, params)
          },
          status: () => resolveLayer()?.status() ?? { active: null, targets: [] },
          onEvent: (listener) => {
            sharedListener = listener
            subscribe(resolveLayer())
          },
          stop: async () => {
            clearInterval(rebind)
            try {
              offSharedEvents?.()
            } catch {
              /* channel already gone */
            }
            offSharedEvents = null
            subscribedLayer = null
          },
        }
        // The channel can be up with zero usable backends; say so now rather than
        // letting the first tool call fail with a confusing error.
        const sharedStatus = this.channel.status()
        const active = sharedStatus?.active?.id ?? sharedStatus?.active ?? null
        if (!active) {
          this.logger.warn?.('[app] 已复用通道，但它当前没有可用后端；先在「OneBot 兼容层」里把后端点通')
        } else {
          this.logger.info?.(`[app] 复用通道，当前后端：${active}`)
        }
      } else {
        const pool = new BackendPool({
          targets: this.config.channel.backends.map((backend) => ({
            id: backend.id,
            adapter: backend.adapter,
            config: {
              transport: backend.transport,
              timeoutMs: backend.timeoutMs,
              autoReconnect: backend.autoReconnect,
              capabilities: backend.capabilities,
              reconnect: backend.reconnect,
              staleTimeoutMs: backend.staleTimeoutMs,
            },
          })),
          ...(this.config.channel.failover ?? {}),
          healthTimeoutMs:
            this.config.channel.failover?.healthTimeoutMs ??
            this.config.channel.timeouts?.healthMs ??
            3_000,
          logger: this.logger,
        })
        await pool.start()
        this.channel = {
          source: 'own',
          call: (action, params) => pool.call(action, params),
          callRaw: (action, params) => pool.callRaw(action, params),
          status: () => pool.status(),
          stop: () => pool.close(),
          onEvent: (listener) => pool.on('event', listener),
        }
      }

      this.startedAt = Date.now()
      this.channel.onEvent((event) => void this.#dispatch(event))
      await this.#startFeatures(normalized.features.enabled)
      // Let the channel package see that an application layer is present, so its
      // card can say "扩展：已接入" instead of the user wondering what is installed.
      const appApi = {
        source: 'dsh-onebot11-extension',
        running: true,
        features: [...this.active.keys()],
        status: () => this.status(),
      }
      globalThis[Symbol.for('dsh-onebot11.app')] = appApi
      return true
    } catch (error) {
      // Close whatever was already built: a half-started channel keeps its own
      // reconnects and its event subscription alive with nobody owning it.
      const channel = this.channel
      this.channel = null
      this.startedAt = null
      if (channel) await channel.stop().catch(() => undefined)
      this.error = error?.message ?? String(error)
      this.logger.error?.(`[app] 启动失败：${this.error}`)
      return false
    }
  }

  /**
   * Retry startup while the channel package has not published itself yet. Bundle
   * activation order is the harness's business; a race here must not leave the
   * extension permanently stopped.
   */
  #scheduleRetry() {
    if (this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.running && !this.closed) void this.start()
    }, 10_000)
    this.retryTimer.unref?.()
  }

  /** The channel package publishes itself under this well-known symbol. */
  #sharedLayer() {
    const api = globalThis[Symbol.for('dsh-onebot11.layer')]
    if (!api || typeof api.call !== 'function') return null
    if (api.running === false) return null
    return api
  }
  /** @param {string[]} enabledIds */
  async #startFeatures(enabledIds) {
    for (const id of enabledIds) {
      const feature = getFeature(id)
      if (!feature) continue
      const raw = this.config.features?.[id] ?? {}
      const config = { ...(feature.defaultConfig ?? {}), ...raw }
      delete config.enabled
      delete config.access
      const access = raw.access === 'everyone' || raw.access === 'admin' ? raw.access : feature.defaultAccess ?? 'admin'
      const ctx = this.#featureContext(feature.id, config, access)
      let declared = []
      try {
        declared = typeof feature.tools === 'function' ? feature.tools(ctx) : []
      } catch (error) {
        // A broken tool declaration must not take down every other feature.
        this.logger.error?.(`[app] 功能 ${feature.id} 的工具声明失败：${error?.message ?? error}`)
        this.failed.set(feature.id, error?.message ?? String(error))
        continue
      }
      // Enforce `access` here rather than in every tool: one place, no feature
      // can forget it, and a refused call never reaches the tool body.
      const tools = declared.map((tool) => ({
        ...tool,
        execute: async (args = {}) => {
          if (access === 'admin') {
            const admins = (ctx.admins ?? []).map((qq) => String(qq).trim())
            const actor = String(args?.actor ?? '').trim()
            if (!actor || !admins.includes(actor)) return { success: false, error: '不可以。' }
          }
          return tool.execute(args ?? {})
        },
      }))
      this.active.set(feature.id, { ctx, tools })
      try {
        await feature.onStart?.(ctx)
      } catch (error) {
        // Counted as failed, not as "running": the card and status() must not
        // claim a feature is up when its own start returned an error.
        this.failed.set(feature.id, error?.message ?? String(error))
        this.active.delete(feature.id)
        this.logger.warn?.(`[app] 功能 ${feature.id} 启动失败：${error?.message ?? error}`)
        continue
      }
      this.failed.delete(feature.id)
      this.logger.info?.(`[app] 功能已启用：${feature.id}（${tools.length} 个工具）`)
    }
  }

  /**
   * @param {string} id
   * @param {Record<string, any>} config
   */
  #featureContext(id, config, access = 'admin') {
    const channel = () => {
      if (!this.channel) throw new Error('通道未运行')
      return this.channel
    }
    const self = this
    return {
      id,
      config,
      // The application enforces ccess before a tool runs; features describe
      // what a tool does, not who may call it.
      access,
      admins: this.config?.admins ?? [],
      // Scratch space for a feature (cooldowns, counters). Cleared when the
      // feature is restarted, which is what "switched off" should mean.
      state: new Map(),
      call: (action, params) => channel().call(action, params),
      callRaw: (action, params) => channel().callRaw(action, params),
      status: () => channel().status(),
      logger: this.logger,
      // Host access is exposed as live getters: the host context exists before
      // the feature starts, but the host factories finish loading after it.
      get dsh() {
        return self.dsh
      },
      get defineTool() {
        return self.hostApi?.defineTool ?? null
      },
      get createUserMessage() {
        return self.hostApi?.createUserMessage ?? null
      },
      /**
       * Read another feature's effective config (defaults merged with the user's
       * values). The chat router needs the persona's `botName` for name matching
       * without keeping a second copy that can drift.
       * @param {string} featureId
       */
      featureConfig: (featureId) => self.featureConfig(featureId),
    }
  }

  /**
   * @param {string} featureId
   * @returns {Record<string, any>}
   */
  featureConfig(featureId) {
    const feature = getFeature(featureId)
    if (!feature) return {}
    const raw = this.config?.features?.[featureId]
    const values = raw && typeof raw === 'object' ? raw : {}
    return { ...(feature.defaultConfig ?? {}), ...values }
  }

  /**
   * Hand one event to every enabled feature.
   *
   * Features run **in parallel**: a feature that talks to the model (the chat
   * router opening a session) can take seconds, and the others — keyword replies,
   * observers — must not queue behind it. Each feature still gets its own error
   * boundary, so one throw cannot silence the rest.
   * @param {Record<string, any>} event
   */
  async #dispatch(event) {
    const jobs = []
    for (const [id, entry] of this.active) {
      const feature = getFeature(id)
      if (typeof feature?.onEvent !== 'function') continue
      jobs.push(
        Promise.resolve()
          .then(() => feature.onEvent(entry.ctx, event))
          .catch((error) => this.logger.warn?.(`[app] 功能 ${id} 处理事件失败：${error?.message ?? error}`)),
      )
    }
    await Promise.all(jobs)
  }

  /** Tool definitions from every enabled feature, for the host to register. */
  toolDefinitions() {
    const definitions = []
    for (const [id, entry] of this.active) {
      for (const tool of entry.tools ?? []) {
        // `access` rides along so the registration wrapper (index.js) can refuse
        // an admin-only call before the tool body runs.
        definitions.push({ featureId: id, access: entry.ctx.access, ...tool })
      }
    }
    return definitions
  }

  async #stopNow() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    for (const [id, entry] of this.active) {
      const feature = getFeature(id)
      try {
        await feature?.onStop?.(entry.ctx)
      } catch (error) {
        this.logger.warn?.(`[app] 功能 ${id} 停止失败：${error?.message ?? error}`)
      }
    }
    this.active.clear()
    const channel = this.channel
    this.channel = null
    this.startedAt = null
    this.retryTimer = null
    this.closed = true
    if (globalThis[Symbol.for('dsh-onebot11.app')]?.source === 'dsh-onebot11-extension') {
      delete globalThis[Symbol.for('dsh-onebot11.app')]
    }
    if (channel) await channel.stop().catch(() => undefined)
  }

  /**
   * Swap the config live. A feature that is switched off stops receiving events
   * immediately, including events already in flight — the loop reads `active`.
   * @param {unknown} nextConfig
   */
  async reconfigure(nextConfig) {
    this.rawConfig = nextConfig
    return this.start()
  }

  status() {
    const channel = this.channel
    const channelStatus = channel ? channel.status() : null
    return {
      running: this.running,
      error: this.error,
      errors: this.errors,
      warnings: this.warnings,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      channel: channelStatus
        ? {
            source: channel.source,
            active: channelStatus.active?.id ?? channelStatus.active ?? null,
            targets: channelStatus.targets ?? [],
            /* this package opens no application-facing port; the channel's card owns that */
          }
        : null,
      features: listFeatures().map((feature) => ({
        ...feature,
        enabled: this.active.has(feature.id),
        ...(this.failed.has(feature.id) ? { failed: this.failed.get(feature.id) } : {}),
      })),
      tools: this.toolStatus,
      config: this.config,
    }
  }

  configSnapshot() {
    return JSON.parse(JSON.stringify(this.config ?? this.rawConfig ?? {}))
  }
}
