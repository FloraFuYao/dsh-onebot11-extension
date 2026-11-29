/**
 * dsh-onebot11-extension — settings card.
 *
 * Same slot contract as the channel's card: `settings.section`, a custom page,
 * theme tokens only, no host client packages. What differs is the model — this
 * page is a list of *features* with their own switches and settings, not a
 * connection editor (the connection belongs to `dsh-onebot11-backend`).
 */
window.__ModuleLoader__.load({
  id: 'dsh-onebot11-extension',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = '/plugins/dsh-onebot11-extension'
    const POLL_MS = 5000

    async function api(path, init) {
      const response = await fetch(`${API}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
        cache: 'no-store',
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (!response.ok) {
        const error = new Error(body?.error || `HTTP ${response.status}`)
        error.body = body
        throw error
      }
      return body
    }

    function Field(props) {
      return h(
        'label',
        { className: 'oap-field' },
        h('span', { className: 'oap-label' }, props.label),
        props.children,
        props.hint ? h('span', { className: 'oap-hint' }, props.hint) : null,
      )
    }

    function Toggle(props) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': props.checked ? 'true' : 'false',
          'aria-label': props.label,
          className: `oap-toggle${props.checked ? ' is-on' : ''}`,
          onClick: () => props.onChange(!props.checked),
        },
        h('span', { className: 'oap-toggle-knob' }),
        h('span', null, props.checked ? '开' : '关'),
      )
    }

    function Notice(props) {
      if (!props.notice) return null
      return h('div', { className: `oap-notice oap-notice--${props.notice.kind ?? 'info'}` }, props.notice.text)
    }

    // ------------------------------------------------------------- form fields

    /**
     * Renders one declared field. Features describe themselves with plain data
     * (`{key, label, type, ...}`) so the card never needs a bespoke editor for a
     * new feature — and nobody has to hand-write JSON to change a persona.
     */
    function FieldControl(props) {
      const { field } = props
      const value = props.value
      const label = h('span', { className: 'oap-label' }, field.label)
      const hint = field.hint ? h('span', { className: 'oap-hint' }, field.hint) : null

      if (field.type === 'textarea') {
        return h(
          'label',
          { className: 'oap-field' },
          label,
          h('textarea', {
            className: 'oap-textarea oap-prose',
            rows: field.rows ?? 6,
            spellCheck: false,
            value: value ?? '',
            placeholder: field.placeholder ?? '',
            onChange: (event) => props.onChange(event.target.value),
          }),
          hint,
        )
      }

      if (field.type === 'select') {
        const options = Array.isArray(field.options) ? field.options : []
        const current = value === undefined || value === null || value === '' ? (options[0]?.value ?? '') : String(value)
        return h(
          'label',
          { className: 'oap-field' },
          label,
          h(
            'select',
            {
              className: 'oap-input',
              value: current,
              onChange: (event) => props.onChange(event.target.value),
            },
            options.map((option) =>
              h('option', { key: option.value, value: option.value }, option.label ?? option.value),
            ),
          ),
          hint,
        )
      }

      if (field.type === 'number') {
        return h(
          'label',
          { className: 'oap-field oap-field--narrow' },
          label,
          h('input', {
            className: 'oap-input',
            type: 'number',
            min: field.min,
            max: field.max,
            value: value === undefined || value === null ? '' : String(value),
            onChange: (event) => {
              const raw = event.target.value
              props.onChange(raw === '' ? undefined : Number(raw))
            },
          }),
          hint,
        )
      }

      if (field.type === 'boolean') {
        return h(
          'div',
          { className: 'oap-field' },
          label,
          h(Toggle, { checked: value === true, label: field.label, onChange: props.onChange }),
          hint,
        )
      }

      if (field.type === 'stringList') {
        const items = Array.isArray(value) ? value : []
        return h(
          'div',
          { className: 'oap-field' },
          label,
          h(
            'div',
            { className: 'oap-list' },
            ...items.map((item, index) =>
              h(
                'div',
                { className: 'oap-list-row', key: `item-${index}` },
                h('input', {
                  className: 'oap-input',
                  type: 'text',
                  value: item ?? '',
                  placeholder: field.placeholder ?? '',
                  onChange: (event) =>
                    props.onChange(items.map((current, i) => (i === index ? event.target.value : current))),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'oap-btn oap-btn--small',
                    onClick: () => props.onChange(items.filter((_, i) => i !== index)),
                    title: '删除这一项',
                  },
                  '删除',
                ),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'oap-btn oap-btn--small',
                onClick: () => props.onChange([...items, '']),
              },
              `＋ ${field.addLabel ?? '添加'}`,
            ),
          ),
          hint,
        )
      }

      if (field.type === 'recordList') {
        const items = Array.isArray(value) ? value : []
        const itemFields = field.itemFields ?? []
        return h(
          'div',
          { className: 'oap-field' },
          label,
          h(
            'div',
            { className: 'oap-list' },
            ...items.map((item, index) =>
              h(
                'div',
                { className: 'oap-record', key: `record-${index}` },
                ...itemFields.map((sub) =>
                  h(
                    'label',
                    { className: 'oap-field oap-field--inline', key: sub.key },
                    h('span', { className: 'oap-label' }, sub.label),
                    h('input', {
                      className: 'oap-input',
                      type: 'text',
                      value: item?.[sub.key] ?? '',
                      placeholder: sub.placeholder ?? '',
                      onChange: (event) =>
                        props.onChange(
                          items.map((current, i) => (i === index ? { ...current, [sub.key]: event.target.value } : current)),
                        ),
                    }),
                  ),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'oap-btn oap-btn--small',
                    onClick: () => props.onChange(items.filter((_, i) => i !== index)),
                  },
                  '删除',
                ),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'oap-btn oap-btn--small',
                onClick: () =>
                  props.onChange([
                    ...items,
                    Object.fromEntries(itemFields.map((sub) => [sub.key, ''])),
                  ]),
              },
              `＋ ${field.addLabel ?? '添加'}`,
            ),
          ),
          hint,
        )
      }

      // text and secret
      return h(
        'label',
        { className: 'oap-field' },
        label,
        h('input', {
          className: 'oap-input',
          type: field.type === 'secret' ? 'password' : 'text',
          value: value ?? '',
          placeholder: field.placeholder ?? '',
          spellCheck: false,
          onChange: (event) => props.onChange(event.target.value),
        }),
        hint,
      )
    }

    function Panel() {
      const [snapshot, setSnapshot] = useState(null)
      const [draft, setDraft] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [openId, setOpenId] = useState(null)
      const [armed, setArmed] = useState(null)
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
        }
      }, [])

      const refresh = useCallback(async (reset = false) => {
        try {
          const payload = await api('/state')
          if (!mounted.current) return
          setSnapshot(payload)
          setLoadError(null)
          if (reset && payload?.state?.config) {
            setDraft(JSON.parse(JSON.stringify(payload.state.config)))
            setDirty(false)
          }
        } catch (error) {
          if (mounted.current) setLoadError(error.message)
        }
      }, [])

      useEffect(() => {
        void refresh(true)
      }, [refresh])

      useEffect(() => {
        const timer = setInterval(() => {
          if (document.visibilityState === 'hidden') return
          void refresh(false)
        }, POLL_MS)
        return () => clearInterval(timer)
      }, [refresh])

      const state = snapshot?.state
      const features = snapshot?.features ?? state?.features ?? []

      const updateFeature = useCallback((id, patch) => {
        setDraft((current) => {
          const next = JSON.parse(JSON.stringify(current ?? {}))
          const previous = next.features?.[id] ?? {}
          // Editing a field invalidates any JSON text the user typed earlier in
          // the raw editor; keeping it would let "应用这段 JSON" silently roll the
          // form back to an older state.
          if (!('__raw' in patch)) delete previous.__raw
          next.features = { ...(next.features ?? {}), [id]: { ...previous, ...patch } }
          return next
        })
        setDirty(true)
        setArmed(null)
        setNotice(null)
      }, [])

      const setFeatureJson = useCallback((id, text) => {
        setDraft((current) => {
          const next = JSON.parse(JSON.stringify(current ?? {}))
          next.features = { ...(next.features ?? {}), [id]: { ...(next.features?.[id] ?? {}), __raw: text } }
          return next
        })
        setDirty(true)
      }, [])

      const save = useCallback(async () => {
        if (!draft) return
        setBusy('save')
        setNotice(null)
        const cleaned = JSON.parse(JSON.stringify(draft))
        // `__raw` is an editor artifact, never part of the config.
        for (const value of Object.values(cleaned.features ?? {})) delete value?.__raw
        try {
          const result = await api('/config', { method: 'POST', body: JSON.stringify({ config: cleaned }) })
          const persisted = result.saved?.mode === 'file'
          const warnings = result.warnings ?? []
          setNotice({
            kind: persisted && warnings.length === 0 ? 'ok' : 'warn',
            text: persisted
              ? `已保存到 ${result.saved.path}${warnings.length ? `\n注意：${warnings.join('；')}` : ''}`
              : `没有写进磁盘：${result.saved?.error ?? '未知原因'}`,
          })
          setDirty(false)
          await refresh(true)
        } catch (error) {
          setNotice({
            kind: 'error',
            text: `保存失败：${error.message}${
          error.body?.errors?.length
            ? `（${error.body.errors.join('；')}）`
            : error.body?.warnings?.length
              ? `（${error.body.warnings.join('；')}）`
              : ''
        }`,
          })
        } finally {
          setBusy(null)
        }
      }, [draft, refresh])

      const act = useCallback(
        async (type, label) => {
          setBusy(type)
          setNotice(null)
          setArmed(null)
          try {
            await api('/action', { method: 'POST', body: JSON.stringify({ type }) })
            await refresh(false)
            setNotice({ kind: 'ok', text: `${label}成功` })
          } catch (error) {
            setNotice({ kind: 'error', text: `${label}失败：${error.message}` })
          } finally {
            setBusy(null)
          }
        },
        [refresh],
      )

      if (loadError && !snapshot) {
        return h(
          'div',
          { className: 'oap-root' },
          h('h2', { className: 'oap-title' }, 'OneBot 11 扩展'),
          h(Notice, { notice: { kind: 'error', text: `读不到插件状态：${loadError}` } }),
          h('button', { type: 'button', className: 'oap-btn', onClick: () => void refresh(true) }, '重试'),
        )
      }
      if (!draft || !state) {
        return h('div', { className: 'oap-root' }, h('h2', { className: 'oap-title' }, 'OneBot 11 扩展'), h('p', { className: 'oap-hint' }, '读取中…'))
      }

      const channel = state.channel
      const activeCount = features.filter((feature) => state.features?.find((item) => item.id === feature.id)?.enabled).length

      return h(
        'div',
        { className: 'oap-root' },
        h(
          'header',
          { className: 'oap-head' },
          h('div', null, h('h2', { className: 'oap-title' }, 'OneBot 11 扩展'), h('p', { className: 'oap-sub' }, '连谁由通道决定，做什么由这里决定。')),
          h(
            'div',
            { className: 'oap-head-status' },
            h('span', { className: `oap-dot oap-dot--${state.running ? (channel?.active ? 'ok' : 'warn') : 'bad'}` }),
            h('span', null, state.running ? (channel?.active ? '运行中' : '已启动 · 无可用后端') : '未运行'),
            channel?.active ? h('span', { className: 'oap-tag' }, channel.active) : null,
          ),
        ),

        h(Notice, { notice }),
        loadError && snapshot
          ? h(Notice, { notice: { kind: 'warn', text: `状态刷新失败（${loadError}），显示的是上一次的数据` } })
          : null,
        !state.running && state.error
          ? h(Notice, { notice: { kind: 'error', text: `应用没有起来：${state.error}` } })
          : null,
        // "功能开着，但模型看不到任何工具" is invisible otherwise, and it looks
        // exactly like a working plugin. The host registry result is the fix.
        state.tools?.error
          ? h(Notice, { notice: { kind: 'error', text: `工具没有注册上：${state.tools.error}` } })
          : null,

        h(
          'div',
          { className: 'oap-cards' },
          h('div', { className: 'oap-stat' }, h('span', { className: 'oap-stat-label' }, '通道后端'), h('strong', null, channel?.active ?? '无')),
          h('div', { className: 'oap-stat' }, h('span', { className: 'oap-stat-label' }, '已启用功能'), h('strong', null, `${activeCount} / ${features.length}`)),
          h('div', { className: 'oap-stat' }, h('span', { className: 'oap-stat-label' }, '已注册工具'), h('strong', null, `${state.tools?.registered ?? 0} 个`)),
          h('div', { className: 'oap-stat' }, h('span', { className: 'oap-stat-label' }, '连接目标'), h('strong', null, `${channel?.targets?.length ?? 0} 个`)),
          h('div', { className: 'oap-stat' }, h('span', { className: 'oap-stat-label' }, '配置' ), h('code', { className: 'oap-code', title: snapshot?.store ?? '' }, '插件自己的文件')),
        ),

        h(
          'section',
          { className: 'oap-section' },
          h(
            'header',
            { className: 'oap-section-head' },
            h('h3', { className: 'oap-section-title' }, '权限'),
            h('p', { className: 'oap-hint' }, '管理员名单只有一份；每个功能再单独选择"谁能用"。'),
          ),
          h(FieldControl, {
            field: {
              key: 'admins',
              label: '管理员 QQ',
              type: 'stringList',
              addLabel: '添加管理员',
              hint: '能要求改本机文件、执行命令、使用管理类功能的 QQ 号',
            },
            value: draft.admins,
            onChange: (next) => {
              setDraft((current) => ({ ...(current ?? {}), admins: next }))
              setDirty(true)
              setArmed(null)
              setNotice(null)
            },
          }),
        ),

        h(
          'section',
          { className: 'oap-section' },
          h('header', { className: 'oap-section-head' }, h('h3', { className: 'oap-section-title' }, '功能'), h('p', { className: 'oap-hint' }, '按用途分组；关掉 = 不注册工具、不收事件、不起定时器。')),
          ...features.map((feature) => {
            const value = draft.features?.[feature.id] ?? {}
            const enabled = value.enabled ?? feature.defaultEnabled
            const enabledRuntime = state.features?.find((item) => item.id === feature.id)?.enabled
            const open = openId === feature.id
            const position = features.findIndex((item) => item.id === feature.id)
            const previousGroup = position > 0 ? features[position - 1].group : null
            const groupHeader =
              feature.group && feature.group !== previousGroup
                ? h('h4', { className: 'oap-group', key: `group-${feature.group}` }, feature.group)
                : null
            return h(
              React.Fragment,
              { key: feature.id },
              groupHeader,
              h(
              'article',
              { className: `oap-feature${open ? ' is-open' : ''}` },
              h(
                'header',
                { className: 'oap-feature-head' },
                h(
                  'button',
                  { type: 'button', className: 'oap-feature-toggle', 'aria-expanded': open ? 'true' : 'false', onClick: () => setOpenId(open ? null : feature.id) },
                  h('span', { className: 'oap-caret' }, open ? '▾' : '▸'),
                  h('span', { className: 'oap-feature-name' }, feature.title),
                  h('span', { className: 'oap-badge' }, feature.id),
                  h('span', { className: 'oap-feature-state' }, enabledRuntime ? '运行中' : enabled ? '已开启（未生效）' : '已关闭'),
                ),
                feature.hasTools
                  ? h('select', {
                      className: 'oap-select',
                      value: value.access ?? feature.defaultAccess ?? 'admin',
                      title: '谁能调用这个功能的工具',
                      onChange: (event) => updateFeature(feature.id, { access: event.target.value }),
                    },
                      h('option', { value: 'admin' }, '仅管理员'),
                      h('option', { value: 'everyone' }, '所有人'),
                    )
                  : null,
                h(Toggle, {
                  checked: Boolean(enabled),
                  label: `启用 ${feature.title}`,
                  onChange: (next) => updateFeature(feature.id, { enabled: next }),
                }),
              ),
              h('p', { className: 'oap-feature-desc' }, feature.description),
              open
                ? h(
                    'div',
                    { className: 'oap-feature-body' },
                    // Real form fields, declared by the feature itself. Nobody
                    // should have to write JSON to change a persona.
                    (feature.fields ?? []).length > 0
                      ? h(
                          React.Fragment,
                          null,
                          ...feature.fields.map((field) =>
                            h(FieldControl, {
                              key: field.key,
                              field,
                              // An untouched field must show the value the feature is
                              // actually using. Without this the form renders "off"
                              // for every default-true switch, and the first click
                              // looks like it turns it on when it really turns it off.
                              value: value[field.key] === undefined ? feature.defaultConfig?.[field.key] : value[field.key],
                              onChange: (next) => updateFeature(feature.id, { [field.key]: next }),
                            }),
                          ),
                        )
                      : h('p', { className: 'oap-hint' }, '这个功能没有可调参数。'),
                    h(
                      'details',
                      { className: 'oap-advanced' },
                      h('summary', null, '高级：整段 JSON'),
                      h(
                        'p',
                        { className: 'oap-hint' },
                        '表单盖不住的字段在这里改。格式错会在下面报出来，不会写坏配置。',
                      ),
                      h('textarea', {
                        className: 'oap-textarea',
                        spellCheck: false,
                        value: value.__raw ?? JSON.stringify(stripRuntime(value), null, 2),
                        onChange: (event) => setFeatureJson(feature.id, event.target.value),
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'oap-btn',
                          onClick: () => {
                            const raw = draft.features?.[feature.id]?.__raw
                            if (raw === undefined) return
                            try {
                              const parsed = JSON.parse(raw)
                              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层必须是对象')
                              updateFeature(feature.id, { ...parsed, __raw: undefined })
                              setNotice({ kind: 'info', text: `${feature.title} 的配置已应用，记得点保存` })
                            } catch (error) {
                              setNotice({ kind: 'error', text: `JSON 不合法：${error.message}` })
                            }
                          },
                        },
                        '应用这段 JSON',
                      ),
                    ),
                  )
                : null,
              ),
            )
          }),
        ),

        h(
          'footer',
          { className: 'oap-footer' },
          h(
            'div',
            { className: 'oap-footer-left' },
            h('button', { type: 'button', className: 'oap-btn oap-btn--primary', disabled: busy === 'save', onClick: () => void save() }, dirty ? '保存并应用' : '保存'),
            h('button', { type: 'button', className: 'oap-btn', onClick: () => void refresh(true) }, '丢弃修改'),
            h('button', { type: 'button', className: 'oap-btn', onClick: () => (armed === 'restart' ? void act('restart', '重启') : (setArmed('restart'), setNotice({ kind: 'info', text: '再点一次「重启」确认' }))) }, '重启'),
            h(
              'button',
              {
                type: 'button',
                className: 'oap-btn',
                // One button, two directions: it used to always send `stop`, so
                // "启动" quietly did nothing on a stopped layer.
                onClick: () => {
                  const action = state.running ? 'stop' : 'start'
                  if (armed === action) {
                    void act(action, state.running ? '停止' : '启动')
                    return
                  }
                  setArmed(action)
                  setNotice({
                    kind: state.running ? 'warn' : 'info',
                    text: state.running ? '停止会断开通道；再点一次确认' : '再点一次「启动」开始运行',
                  })
                },
              },
              state.running ? '停止' : '启动',
            ),
            dirty ? h('span', { className: 'oap-hint' }, '有未保存的修改') : null,
          ),
          h('span', { className: 'oap-hint', title: snapshot?.store ?? '' }, '加功能看 docs/GUIDE.md'),
        ),

        h('style', null, CSS),
      )
    }

    /** The editor keeps `__raw` next to the real fields; never send it. */
    function stripRuntime(value) {
      const copy = { ...value }
      delete copy.__raw
      return copy
    }

    const CSS = `
.oap-root{display:flex;flex-direction:column;gap:16px;font-size:inherit;line-height:1.5;color:var(--dsw-alias-label-primary,#1f2328)}
.oap-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.oap-title{font-size:17px;font-weight:600;margin:0}
.oap-sub{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary,#6e7781)}
.oap-head-status{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.oap-stat{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06));min-width:0}
.oap-stat-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781)}
.oap-stat strong{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oap-code{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-section{display:flex;flex-direction:column;gap:10px}
.oap-section-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.oap-section-title{font-size:14px;font-weight:600;margin:0}
.oap-group{margin:6px 0 0;font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,#57606a);text-transform:none}
.oap-group:first-child{margin-top:0}
.oap-select{padding:4px 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.10));color:inherit;font-size:11px;cursor:pointer;flex:none}
.oap-feature{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05));overflow:hidden}
.oap-feature-head{display:flex;align-items:center;gap:10px;padding:9px 11px;flex-wrap:wrap}
.oap-feature-toggle{display:flex;align-items:center;gap:8px;background:transparent;border:0;color:inherit;cursor:pointer;font-size:13px;padding:0;text-align:left;flex:1 1 220px;min-width:0}
.oap-feature-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oap-feature-state{font-size:11px;color:var(--dsw-alias-label-secondary,#57606a);flex:none;white-space:nowrap}
.oap-badge{font-size:10px;padding:1px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));color:var(--dsw-alias-label-secondary,#57606a);flex:none}
.oap-caret{width:12px;color:var(--dsw-alias-label-tertiary,#6e7781)}
.oap-feature-desc{margin:0;padding:0 11px 9px;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-feature-body{display:flex;flex-direction:column;gap:8px;padding:0 11px 11px}
.oap-textarea{width:100%;box-sizing:border-box;min-height:120px;padding:9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.10));color:inherit;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.5;outline:none;resize:vertical}
.oap-textarea:focus{border-color:var(--dsw-alias-brand-primary,#2f81f7)}
.oap-toggle{display:inline-flex;align-items:center;gap:8px;padding:5px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:transparent;color:inherit;cursor:pointer;font-size:12px;flex:none}
.oap-toggle-knob{width:26px;height:14px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-dimmed,#8b949e) 45%,transparent);position:relative;transition:background .15s}
.oap-toggle-knob::after{content:'';position:absolute;top:2px;left:2px;width:10px;height:10px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);transition:transform .15s}
.oap-toggle.is-on .oap-toggle-knob{background:var(--dsw-alias-brand-primary,#2f81f7)}
.oap-toggle.is-on .oap-toggle-knob::after{transform:translateX(12px)}
.oap-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:inherit;font-size:12px;cursor:pointer}
.oap-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.16))}
.oap-btn:disabled{opacity:.5;cursor:not-allowed}
.oap-btn--primary{background:var(--dsw-alias-button-primary-fill,#2f81f7);border-color:transparent;color:var(--dsw-alias-brand-primary-invert,#fff)}
.oap-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#3b7ce8)}
.oap-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none;background:var(--dsw-alias-label-dimmed,#8b949e)}
.oap-dot--ok{background:var(--dsw-alias-label-success,#2ea043)}
.oap-dot--warn{background:var(--dsw-alias-label-warning,#d29922)}
.oap-dot--bad{background:var(--dsw-alias-label-error,#f85149)}
.oap-tag{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.18));color:var(--dsw-alias-label-secondary,#57606a)}
.oap-notice{padding:9px 12px;border-radius:9px;font-size:12px;border:1px solid transparent;color:var(--dsw-alias-label-primary,#1f2328);white-space:pre-line}
.oap-notice--ok{background:color-mix(in srgb,var(--dsw-alias-label-success,#2ea043) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-success,#2ea043) 35%,transparent)}
.oap-notice--error{background:color-mix(in srgb,var(--dsw-alias-label-error,#f85149) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-error,#f85149) 35%,transparent)}
.oap-notice--warn{background:color-mix(in srgb,var(--dsw-alias-label-warning,#d29922) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-warning,#d29922) 35%,transparent)}
.oap-notice--info{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.22))}
.oap-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22))}
.oap-footer-left{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.oap-field{display:flex;flex-direction:column;gap:4px}
.oap-label{font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#6e7781);margin:0}
.oap-input{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.10));color:inherit;font-size:13px;font-family:inherit;outline:none}
.oap-input:focus{border-color:var(--dsw-alias-brand-primary,#2f81f7)}
.oap-field--narrow{max-width:180px}
.oap-field--inline{flex:1 1 140px;min-width:120px}
.oap-list{display:flex;flex-direction:column;gap:6px}
.oap-list-row{display:flex;gap:6px;align-items:center}
.oap-record{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;padding:8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.05))}
.oap-btn--small{padding:4px 9px;font-size:11px}
.oap-advanced{margin-top:6px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(127,127,127,.25));padding-top:8px}
.oap-advanced summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary,#57606a)}
.oap-advanced[open] summary{margin-bottom:6px}
.oap-prose{font-family:inherit;font-size:13px;line-height:1.6}
`

    function SettingsGlyph(props) {
      const size = props?.size ?? 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': 'true', focusable: 'false', style: { display: 'block' } },
        h('path', { d: 'M7 21.5c3.6-2.6 7.2-2.6 10.8 0s7.2 2.6 10.8 0', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round' }),
        h('path', { d: 'M7 14.5c3.6-2.6 7.2-2.6 10.8 0s7.2 2.6 10.8 0', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', opacity: 0.55 }),
        h('circle', { cx: 18, cy: 27.4, r: 2.4, fill: 'currentColor' }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () =>
          slots.register({ name: 'settings.section', id: 'onebot11-extension', order: 41, label: 'OneBot 扩展' }, () => h(Panel)),
        )
        try {
          slots.inject('settings.section.icon', () =>
            slots.register({ name: 'settings.section.icon', id: 'onebot11-extension' }, SettingsGlyph),
          )
        } catch {
          /* no icon slot in this shell */
        }
      },
    }
  },
})
