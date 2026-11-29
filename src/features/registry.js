/**
 * Feature contract.
 *
 * A feature is a small, self-describing unit of behaviour. The application never
 * imports a feature directly: it reads the registry, checks the user's switches,
 * and hands each enabled feature a context. That is what makes "turn this off"
 * mean something — a disabled feature registers no tools, receives no events and
 * starts no timers.
 *
 * @typedef {Object} FeatureContext
 * @property {string} id                    feature id (also the switch key)
 * @property {Record<string, any>} config    this feature's own config object
 * @property {(action: string, params?: object) => Promise<any>} call
 *           OneBot 11 action through the channel; unsupported actions throw
 * @property {(action: string, params?: object) => Promise<{status: string, retcode: number, data: any, wording?: string}>} callRaw
 * @property {() => Record<string, any>} status  channel status (active backend, targets)
 * @property {Record<string, Function>} logger
 *
 * @typedef {Object} Feature
 * @property {string} id
 * @property {string} title                 shown in the settings card
 * @property {string} description
 * @property {boolean} [defaultEnabled]
 * @property {'admin'|'everyone'} [defaultAccess]  who may call this feature's tools
 * @property {string} [group]        settings-card grouping, e.g. '人设' / '群管理'
 * @property {Record<string, any>} [defaultConfig]
 * @property {(ctx: FeatureContext) => Array<{name: string, description: string, parameters?: object, execute: Function}>} [tools]
 *           tool definitions, registered while the feature is enabled
 * @property {(ctx: FeatureContext, event: Record<string, any>) => void|Promise<void>} [onEvent]
 * @property {(ctx: FeatureContext) => void|Promise<void>} [onStart]
 * @property {(ctx: FeatureContext) => void|Promise<void>} [onStop]
 */

/** @type {Map<string, Feature>} */
const registry = new Map()

/**
 * Register a feature (or replace the one already registered under that id).
 *
 * Replacement is deliberate, not sloppiness: a bundle reload re-evaluates the
 * module while the registry lives on, and a linked package directory plus its
 * profile junction are two module URLs for the same file. Comparing metadata to
 * decide "same feature?" therefore fires on the most ordinary event there is —
 * editing a feature's description — and the plugin then refuses to start. The
 * newest definition is the one whose code is running, so it wins; `Map.set` on
 * an existing key keeps the original card position.
 *
 * @param {Feature} feature
 * @returns {Feature}
 */
export function defineFeature(feature) {
  if (!feature?.id) throw new Error('feature requires an id')
  if (!feature.title) throw new Error(`feature "${feature.id}" requires a title`)
  registry.set(feature.id, feature)
  return feature
}

/** @param {string} id */
export function getFeature(id) {
  return registry.get(id) ?? null
}

/** Catalogue for the settings card and for `docs/GUIDE.md` readers. */
/**
 * Catalogue for the settings card and for `docs/GUIDE.md` readers.
 *
 * `fields` is what makes the card a real form instead of a JSON box: each entry
 * is pure data (`{key, label, type, ...}`) that the client renders. Supported
 * types: text | textarea | number | boolean | secret | select | stringList | recordList.
 * `select` needs `options: [{value, label}]` and is stored as the chosen value string.
 */
export function listFeatures() {
  return [...registry.values()].map((feature) => ({
    id: feature.id,
    title: feature.title,
    description: feature.description,
    defaultEnabled: feature.defaultEnabled ?? false,
    defaultAccess: feature.defaultAccess ?? 'admin',
    group: feature.group ?? '其他',
    defaultConfig: feature.defaultConfig ?? {},
    fields: feature.fields ?? [],
    hasTools: typeof feature.tools === 'function',
    hasEvents: typeof feature.onEvent === 'function',
  }))
}

/**
 * Turn a `features` config object into "which ids are on".
 *
 * Unknown ids are reported instead of silently ignored: a typo in a config that
 * silently disables the feature you just wrote is a bad afternoon.
 *
 * @param {Record<string, any>} [config]
 * @returns {{enabled: string[], disabled: string[], unknown: string[]}}
 */
export function resolveSwitches(config = {}) {
  // A corrupt store or a hand-written POST can make this a string. Falling back
  // to "nothing switched on" beats throwing inside start() (which used to leave
  // the plugin loaded but inert, with nothing in the card explaining why).
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const enabled = []
  const disabled = []
  const unknown = []
  const declared = new Set(listFeatures().map((feature) => feature.id))

  for (const [id, value] of Object.entries(source)) {
    if (!declared.has(id)) {
      unknown.push(id)
      continue
    }
    const on = typeof value === 'object' && value !== null ? value.enabled !== false : value !== false
    if (on) enabled.push(id)
    else disabled.push(id)
  }

  // Anything the user did not mention follows its own default.
  for (const feature of registry.values()) {
    if (feature.id in source) continue
    if (feature.defaultEnabled) enabled.push(feature.id)
    else disabled.push(feature.id)
  }

  return { enabled, disabled, unknown }
}
