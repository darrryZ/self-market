/**
 * dsh-workbuddy-hub — browser half.
 *
 * A settings card that turns the local WorkBuddy desktop client's login into a
 * DSH model provider. The card itself never touches credentials: it asks the
 * host half (`lib/routes.js`) to scan the desktop client read-only, to recover
 * the at-rest key, and to import the credentials the user picked. The host
 * half owns the gateway process and the pi-ai adapter.
 *
 * ## Why this is a hand-written bundle
 *
 * DSH loads client halves through `window.__ModuleLoader__`; there is no
 * bundler step in this package (see docs/PLUGIN-SPEC.md §3, §5). The factory
 * receives `require` and can only resolve host-provided modules — `react` is
 * the one we need. Everything else is plain ES2020: no JSX, no TypeScript, no
 * imports. `node --check` validates the syntax without executing it.
 *
 * ## Wire contract (mirrors lib/contract.js)
 *
 * Six same-origin routes under `/dsh-workbuddy-hub/api`, all `POST`, all JSON,
 * all answering the envelope `{ ok: true, ... }` / `{ ok: false, error }`.
 * The card has exactly one communication channel: `callApi` below.
 *
 * ## Privacy
 *
 * The host half truncates uids and drops tokens before the payload reaches the
 * browser, and this card does not re-expose what it is given: it renders the
 * credential's basename only (never the absolute path), never a token, never
 * the full uid. The at-rest key stays in the gateway's memory.
 */
window.__ModuleLoader__.load({
  id: 'dsh-workbuddy-hub',
  factory: function (require) {
    'use strict'

    var module = { exports: {} }
    var exports = module.exports
    // The host module system provides react as a module, never as a global.
    var React = require('react')
    var h = React.createElement
    // There is no JSX runtime and no named-import syntax here, so the two
    // hooks this card uses are bound once. Calling bare `useState()` without
    // this alias would be a ReferenceError in the browser: `React` is the only
    // identifier the factory receives.
    var useState = React.useState
    var useEffect = React.useEffect

    // ---------------------------------------------------------------- contract
    //
    // Repeated from lib/contract.js on purpose: this file cannot import it at
    // runtime. Keep both sides in sync when the API changes.

    var API_PREFIX = '/dsh-workbuddy-hub/api'
    var ENDPOINTS = {
      status: '/status',
      scan: '/scan',
      recoverKey: '/recover-key',
      import: '/import',
      refresh: '/refresh',
      restart: '/restart',
    }

    var BUSY_LABEL = {
      status: '正在连接 DSH 宿主…',
      scan: '扫描中…',
      import: '导入中…',
      recover: '回收中…',
      refresh: '刷新中…',
      restart: '重启中…',
    }

    // -------------------------------------------------------------- transport

    function errorMessage(error) {
      if (!error) return '未知错误'
      if (typeof error === 'string') return error
      if (error.message) return String(error.message)
      return String(error)
    }

    function failure(response, fallback) {
      if (response && typeof response.error === 'string' && response.error) return response.error
      return fallback
    }

    /**
     * The card's only channel to the host half.
     *
     * Always POST: the routes are mutating by nature (scan/import/restart) and
     * the spec gives `/status` the same POST shape (see the contract note in
     * docs/PLUGIN-SPEC.md §4.5, which names POST /status). A non-JSON response
     * is turned into an `ok:false` envelope rather than thrown at the UI, so
     * every caller has one shape to handle.
     */
    async function callApi(path, body) {
      var init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }
      if (body !== undefined) init.body = JSON.stringify(body)

      var response
      try {
        response = await fetch(API_PREFIX + path, init)
      } catch (error) {
        return { ok: false, error: '请求未送达 DSH 宿主：' + errorMessage(error) }
      }

      var text
      try {
        text = await response.text()
      } catch (error) {
        return { ok: false, error: '读取宿主响应失败：' + errorMessage(error) }
      }

      var payload
      try {
        payload = text ? JSON.parse(text) : {}
      } catch {
        return {
          ok: false,
          error: 'DSH 宿主返回了非 JSON 响应（HTTP ' + response.status + '）',
        }
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, error: 'DSH 宿主返回了意外的响应形状' }
      }
      if (typeof payload.ok !== 'boolean') {
        // Be liberal with a host that returns a bare object: the spec's
        // envelope is authoritative, but a missing flag is not an error by
        // itself.
        payload.ok = response.ok !== false
      }
      if (!payload.ok && !payload.error) {
        payload.error = 'DsH 宿主返回失败（HTTP ' + response.status + '）'
      }
      return payload
    }

    // ------------------------------------------------------------------ styles
    //
    // Inline styles only (no build step, no CSS file to ship), with the DSH
    // alias variables and a neutral fallback so the card stays legible on a
    // host that has not defined one of them.

    var COLOR = {
      labelPrimary: 'var(--dsw-alias-label-primary, #e6e6e6)',
      labelSecondary: 'var(--dsw-alias-label-secondary, #a1a1aa)',
      labelTertiary: 'var(--dsw-alias-label-tertiary, #8b8b93)',
      border: 'var(--dsw-alias-border-l2, #36373b)',
      // Host primary-button pair: in the dark theme both the fill and the
      // foreground are theme tokens (white fill + black text), so hardcoding
      // `#fff` here produced white-on-white invisible buttons. Never mix the
      // fill token with a literal text colour.
      primaryFill: 'var(--dsw-alias-button-primary-fill, #4d6bfe)',
      primaryForeground: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
      success: 'var(--dsw-alias-state-success-primary, #16a34a)',
      warning: 'var(--dsw-alias-state-warning-primary, #d97706)',
      error: 'var(--dsw-alias-state-error-primary, #dc2626)',
      surface: 'var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.04))',
      mono: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace',
    }

    var S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        width: '100%',
        boxSizing: 'border-box',
        color: COLOR.labelPrimary,
        fontSize: '13px',
        lineHeight: '1.5',
      },
      header: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      titleRow: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
      },
      brand: {
        fontSize: '15px',
        fontWeight: 600,
        color: COLOR.labelPrimary,
      },
      dot: {
        display: 'inline-block',
        flex: 'none',
        width: '8px',
        height: '8px',
        borderRadius: '50%',
      },
      gatewayText: {
        fontSize: '12px',
        color: COLOR.labelSecondary,
      },
      chip: {
        fontSize: '11px',
        lineHeight: '18px',
        padding: '0 8px',
        borderRadius: '999px',
        border: '1px solid ' + COLOR.border,
        color: COLOR.labelSecondary,
        whiteSpace: 'nowrap',
      },
      subtitle: {
        margin: 0,
        fontSize: '12px',
        color: COLOR.labelTertiary,
      },
      alert: {
        margin: 0,
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid ' + COLOR.error,
        background: 'rgba(220, 38, 38, 0.10)',
        color: COLOR.error,
        fontSize: '12.5px',
      },
      notice: {
        margin: 0,
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid ' + COLOR.success,
        background: 'rgba(22, 163, 74, 0.10)',
        color: COLOR.success,
        fontSize: '12.5px',
      },
      warnBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px',
        borderRadius: '8px',
        border: '1px solid ' + COLOR.warning,
        background: 'rgba(217, 119, 6, 0.10)',
      },
      warnText: {
        margin: 0,
        fontSize: '12px',
        color: COLOR.warning,
        wordBreak: 'break-word',
      },
      grid: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
        gap: '8px',
      },
      statCell: {
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid ' + COLOR.border,
        background: COLOR.surface,
        minWidth: 0,
      },
      statLabel: {
        fontSize: '11px',
        color: COLOR.labelTertiary,
      },
      statValue: {
        fontSize: '14px',
        fontWeight: 600,
        color: COLOR.labelPrimary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      actions: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
      },
      btn: {
        appearance: 'none',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '1.5',
        padding: '5px 14px',
        borderRadius: '8px',
        cursor: 'pointer',
        border: '1px solid ' + COLOR.border,
        background: 'transparent',
        color: COLOR.labelSecondary,
      },
      btnPrimary: {
        appearance: 'none',
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '1.5',
        padding: '5px 14px',
        borderRadius: '8px',
        cursor: 'pointer',
        border: '1px solid transparent',
        background: COLOR.primaryFill,
        color: COLOR.primaryForeground,
        fontWeight: 500,
      },
      btnSmall: {
        appearance: 'none',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '1.5',
        padding: '2px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid ' + COLOR.border,
        background: 'transparent',
        color: COLOR.labelSecondary,
        whiteSpace: 'nowrap',
      },
      btnDisabled: {
        opacity: 0.4,
        cursor: 'default',
      },
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        minWidth: 0,
      },
      sectionHead: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
      },
      sectionTitle: {
        fontSize: '13px',
        fontWeight: 600,
        color: COLOR.labelPrimary,
      },
      hint: {
        margin: 0,
        padding: '10px',
        borderRadius: '8px',
        border: '1px dashed ' + COLOR.border,
        color: COLOR.labelSecondary,
        fontSize: '12px',
      },
      tableWrap: {
        width: '100%',
        overflowX: 'auto',
        border: '1px solid ' + COLOR.border,
        borderRadius: '8px',
      },
      table: {
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: '12.5px',
      },
      th: {
        textAlign: 'left',
        padding: '6px 10px',
        fontWeight: 500,
        color: COLOR.labelTertiary,
        borderBottom: '1px solid ' + COLOR.border,
        whiteSpace: 'nowrap',
      },
      td: {
        padding: '8px 10px',
        borderBottom: '1px solid ' + COLOR.border,
        verticalAlign: 'top',
        color: COLOR.labelPrimary,
      },
      nick: {
        fontWeight: 500,
        color: COLOR.labelPrimary,
        wordBreak: 'break-word',
      },
      file: {
        marginTop: '2px',
        fontSize: '11px',
        color: COLOR.labelTertiary,
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
        wordBreak: 'break-all',
      },
      badge: {
        display: 'inline-block',
        fontSize: '11px',
        lineHeight: '18px',
        padding: '0 8px',
        borderRadius: '999px',
        border: '1px solid currentColor',
        whiteSpace: 'nowrap',
      },
      listBox: {
        border: '1px solid ' + COLOR.border,
        borderRadius: '8px',
        overflow: 'hidden',
      },
      listRow: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '8px 10px',
        borderBottom: '1px solid ' + COLOR.border,
      },
      listMain: {
        minWidth: 0,
        flex: '1 1 auto',
      },
      listTitle: {
        fontWeight: 500,
        color: COLOR.labelPrimary,
        wordBreak: 'break-word',
      },
      listMeta: {
        marginTop: '2px',
        fontSize: '11px',
        color: COLOR.labelTertiary,
        fontFamily: COLOR.mono,
        wordBreak: 'break-all',
      },
      listSide: {
        flex: 'none',
        textAlign: 'right',
        fontSize: '11px',
        lineHeight: '18px',
        color: COLOR.labelSecondary,
        whiteSpace: 'nowrap',
      },
      modelsBox: {
        maxHeight: '260px',
        overflowY: 'auto',
        border: '1px solid ' + COLOR.border,
        borderRadius: '8px',
      },
      modelRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '6px 10px',
        borderBottom: '1px solid ' + COLOR.border,
      },
      modelTags: {
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: '5px',
        flex: 'none',
      },
      tag: {
        display: 'inline-block',
        fontSize: '10.5px',
        lineHeight: '16px',
        padding: '0 6px',
        borderRadius: '4px',
        border: '1px solid ' + COLOR.border,
        color: COLOR.labelSecondary,
        whiteSpace: 'nowrap',
      },
      hintBox: {
        margin: 0,
        padding: '10px',
        borderRadius: '8px',
        border: '1px dashed ' + COLOR.border,
        color: COLOR.labelSecondary,
        fontSize: '12px',
        lineHeight: '1.7',
      },
      configBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '10px',
        borderRadius: '8px',
        border: '1px solid ' + COLOR.border,
        background: COLOR.surface,
        fontSize: '12px',
        lineHeight: '1.7',
        color: COLOR.labelSecondary,
      },
      code: {
        fontFamily: COLOR.mono,
        fontSize: '11.5px',
        padding: '1px 5px',
        borderRadius: '4px',
        border: '1px solid ' + COLOR.border,
        color: COLOR.labelPrimary,
        wordBreak: 'break-all',
      },
      footer: {
        margin: 0,
        fontSize: '11px',
        lineHeight: '1.6',
        color: COLOR.labelTertiary,
      },
    }

    var TONE_COLOR = {
      ok: COLOR.success,
      warn: COLOR.warning,
      error: COLOR.error,
      muted: COLOR.labelTertiary,
    }

    function merge(base, patch) {
      var out = {}
      var key
      for (key in base) {
        if (Object.prototype.hasOwnProperty.call(base, key)) out[key] = base[key]
      }
      for (key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) out[key] = patch[key]
      }
      return out
    }

    // ------------------------------------------------------------ presentation

    function countReady(accounts) {
      var ready = 0
      for (var i = 0; i < accounts.length; i += 1) {
        if (accounts[i] && accounts[i].ready === true) ready += 1
      }
      return ready
    }

    /**
     * Map one detected credential onto the four states the table can show.
     *
     * `expiresAt` is Unix seconds; the host may leave it 0 when the token has
     * no exp claim, and that is not an error. The order matters: an encrypted
     * credential without a recovered key cannot be imported even when the
     * envelope parses, and a past expiry is more informative than the generic
     * "not importable".
     */
    function credentialState(entry) {
      if (!entry) return { label: '未知', tone: 'muted' }
      if (entry.readable === false) return { label: '读取失败', tone: 'error' }
      if (entry.needsKey) return { label: '已加密需回收', tone: 'warn' }
      var expiresAt = Number(entry.expiresAt)
      if (expiresAt > 0 && expiresAt * 1000 <= Date.now()) return { label: '已过期', tone: 'warn' }
      if (entry.valid === true) return { label: '可导入', tone: 'ok' }
      return { label: '不可导入', tone: 'error' }
    }

    function nicknameOf(entry) {
      if (entry && typeof entry.nickname === 'string' && entry.nickname) return entry.nickname
      return '未命名账号'
    }

    function regionOf(entry) {
      if (!entry) return '—'
      if (typeof entry.realmName === 'string' && entry.realmName) return entry.realmName
      if (typeof entry.realm === 'string' && entry.realm) return entry.realm
      return '—'
    }

    function remainingText(entry) {
      if (!entry) return '—'
      if (typeof entry.expiresIn === 'string' && entry.expiresIn) return entry.expiresIn
      var expiresAt = Number(entry.expiresAt)
      if (expiresAt > 0) {
        return new Date(expiresAt * 1000).toLocaleDateString('zh-CN')
      }
      return '未知'
    }

    function expiryTitle(entry) {
      var expiresAt = Number(entry && entry.expiresAt)
      if (!(expiresAt > 0)) return ''
      return '到期时间：' + new Date(expiresAt * 1000).toLocaleString('zh-CN')
    }

    /** Compact token budget: 1_000_000 → 1M, 192_000 → 192K. */
    function formatTokens(value) {
      var n = Number(value)
      if (!(n > 0)) return '—'
      if (n >= 1000000) {
        var millions = n / 1000000
        return (Math.round(millions * 10) / 10) + 'M'
      }
      if (n >= 1000) return Math.round(n / 1000) + 'K'
      return String(n)
    }

    /** Human name for the gateway's active upstream exit. */
    function realmLabel(value) {
      if (typeof value !== 'string' || value === '') return '自动'
      if (value === 'intl') return '国际版'
      if (value === 'cn') return '国内版'
      if (value === 'appaiwork') return '私有化（appaiwork）'
      return value
    }

    function modelHasImage(model) {
      return !!(model && Array.isArray(model.input) && model.input.indexOf('image') >= 0)
    }

    function button(label, onClick, options) {
      var opts = options || {}
      var style = opts.primary ? S.btnPrimary : opts.small ? S.btnSmall : S.btn
      if (opts.disabled) style = merge(style, S.btnDisabled)
      return h(
        'button',
        {
          type: 'button',
          onClick: onClick,
          disabled: opts.disabled === true,
          title: opts.title || undefined,
          'aria-busy': opts.busy ? 'true' : undefined,
          style: style,
        },
        label,
      )
    }

    // ------------------------------------------------------------------ sketch

    function WorkBuddyHubSection(props) {
      // `inject()` hands us the API caller. Fall back to the module-level one
      // so the component also renders in isolation (tests, future reuse).
      var call = props && typeof props.call === 'function' ? props.call : callApi

      // Unmount guard. State is the only place a ref may live without
      // useRef; the object identity is stable for the component's lifetime and
      // its `alive` flag flips off in the effect cleanup. Every async action
      // re-checks it before calling setState, so a late response after the
      // user leaves the settings page cannot warn.
      var aliveState = useState(function () {
        return { alive: true }
      })
      var alive = aliveState[0]

      var statePair = useState({
        busy: 'status',
        status: null,
        scan: null,
        error: null,
        notice: null,
        importing: null,
      })
      var state = statePair[0]
      var setState = statePair[1]

      function patch(next) {
        if (!alive.alive) return
        setState(function (prev) {
          return merge(prev, next)
        })
      }

      // Initial status: fast, and it must never trigger a scan (a scan walks
      // the desktop client's credential directory). A rejected call is
      // normalised rather than thrown.
      useEffect(function () {
        alive.alive = true
        var cancelled = false

        function applyStatus(response) {
          if (cancelled || !alive.alive) return
          if (response && response.ok) {
            setState(function (prev) {
              return merge(prev, { busy: null, status: response, error: null })
            })
          } else {
            setState(function (prev) {
              return merge(prev, { busy: null, error: failure(response, '无法读取插件状态') })
            })
          }
        }

        var pending
        try {
          pending = call(ENDPOINTS.status)
        } catch (error) {
          pending = { ok: false, error: errorMessage(error) }
        }
        Promise.resolve(pending).then(applyStatus, function (error) {
          if (cancelled || !alive.alive) return
          setState(function (prev) {
            return merge(prev, { busy: null, error: '无法读取插件状态：' + errorMessage(error) })
          })
        })

        return function () {
          cancelled = true
          alive.alive = false
        }
      }, [])

      // ------------------------------------------------------------- actions

      async function scan(noticeAfter) {
        patch({ busy: 'scan', error: null, notice: null, importing: null })
        var response = await call(ENDPOINTS.scan)
        if (!alive.alive) return
        if (!response || !response.ok) {
          patch({ busy: null, error: failure(response, '扫描桌面客户端失败') })
          return
        }
        patch({
          busy: null,
          error: null,
          notice: typeof noticeAfter === 'string' && noticeAfter ? noticeAfter : null,
          scan: {
            detected: Array.isArray(response.detected) ? response.detected : [],
            accounts: Array.isArray(response.accounts) ? response.accounts : [],
            atrest: response.atrest || null,
          },
        })

        // `/scan` calls `gateway.ensure()` on the host, so the initial status
        // can legitimately predate a cold start ("not running" while the scan
        // just started it). Re-read the cheap status so the header and the
        // start-gateway banner stop contradicting the table. A failure here is
        // not worth an alert: the scan itself already succeeded.
        var latest = await call(ENDPOINTS.status)
        if (!alive.alive) return
        if (latest && latest.ok) patch({ status: latest, error: null })
      }

      async function recoverKey(realms) {
        patch({ busy: 'recover', error: null, notice: null })
        // `realm` is optional on the route. Pass it only when every encrypted
        // credential points at the same realm; a mixed list must be decided by
        // the gateway instead of this card guessing.
        var body
        if (Array.isArray(realms) && realms.length === 1) body = { realm: realms[0] }
        var response = await call(ENDPOINTS.recoverKey, body)
        if (!alive.alive) return
        if (!response || !response.ok) {
          patch({ busy: null, error: failure(response, '回收 at-rest 密钥失败') })
          return
        }
        var message = typeof response.msg === 'string' && response.msg
          ? response.msg
          : '已从桌面客户端回收 at-rest 密钥'
        await scan(message)
      }

      /**
       * Shared tail for both import paths: report what landed, fold the new
       * model count into the status snapshot, then re-scan (the rows that were
       * importable are now already in the pool, and the gateway may mark them
       * differently).
       */
      async function finishImport(response) {
        if (!alive.alive) return
        if (!response || !response.ok) {
          patch({ busy: null, importing: null, error: failure(response, '导入账号失败') })
          return
        }
        var imported = Array.isArray(response.imported) ? response.imported.length : 0
        var modelCount = typeof response.modelCount === 'number' ? response.modelCount : null
        var message = imported > 0
          ? '已导入 ' + imported + ' 个账号' +
            (modelCount !== null ? '，模型已刷新（' + modelCount + ' 个模型）' : '，模型已刷新')
          : '没有新的账号被导入'
        if (response && response.realmSwitched === true && typeof response.realm === 'string') {
          message += '；出口已自动切到 ' + realmLabel(response.realm)
        }

        setState(function (prev) {
          var next = merge(prev, { error: null, notice: message, importing: null })
          if (modelCount !== null && next.status && next.status.provider) {
            next.status = merge(next.status, {
              provider: merge(next.status.provider, { modelCount: modelCount }),
            })
          }
          return next
        })

        await scan(message)
      }

      async function importOne(entry) {
        if (!entry || typeof entry.path !== 'string' || !entry.path) {
          patch({ error: '这条凭据缺少导入路径，无法导入' })
          return
        }
        patch({ busy: 'import', importing: entry.path, error: null, notice: null })
        var response = await call(ENDPOINTS.import, { path: entry.path })
        await finishImport(response)
      }

      async function importAll() {
        patch({ busy: 'import', importing: '*', error: null, notice: null })
        var response = await call(ENDPOINTS.import, { all: true })
        await finishImport(response)
      }

      async function refresh() {
        patch({ busy: 'refresh', error: null, notice: null })
        var response = await call(ENDPOINTS.refresh)
        if (!alive.alive) return
        if (!response || !response.ok) {
          patch({ busy: null, error: failure(response, '刷新失败') })
          return
        }
        var count = response.provider && typeof response.provider.modelCount === 'number'
          ? response.provider.modelCount
          : null
        var filtered = response.provider && Array.isArray(response.provider.rejectedModels)
          ? response.provider.rejectedModels.length
          : 0
        patch({
          busy: null,
          status: response,
          error: null,
          notice: count !== null
            ? '已刷新：模型 ' + count + ' 个' + (filtered > 0 ? '（已过滤 ' + filtered + ' 个当前出口不可用的模型）' : '')
            : '已刷新',
        })
      }

      async function restart() {
        patch({ busy: 'restart', error: null, notice: null })
        var response = await call(ENDPOINTS.restart)
        if (!alive.alive) return
        if (!response || !response.ok) {
          patch({ busy: null, error: failure(response, '重启网关失败') })
          return
        }
        patch({ busy: null, status: response, error: null, notice: '网关已重启，模型目录已刷新' })
      }

      // ------------------------------------------------------------ rendering

      var busy = state.busy
      var status = state.status
      var gateway = status && status.gateway ? status.gateway : null
      var provider = status && status.provider ? status.provider : null
      var running = !!(gateway && gateway.running === true)

      var detected = state.scan ? state.scan.detected : null
      var scanAccounts = state.scan ? state.scan.accounts : null
      var statusAccounts = status && status.accounts && !Array.isArray(status.accounts)
        ? status.accounts
        : null
      var accountTotal = scanAccounts
        ? scanAccounts.length
        : statusAccounts && typeof statusAccounts.total === 'number'
          ? statusAccounts.total
          : 0
      var accountReady = scanAccounts
        ? countReady(scanAccounts)
        : statusAccounts && typeof statusAccounts.ready === 'number'
          ? statusAccounts.ready
          : 0

      var modelCount = provider && typeof provider.modelCount === 'number' ? provider.modelCount : null
      var realm = status && typeof status.realm === 'string' ? status.realm : ''
      var pluginVersion = status && typeof status.pluginVersion === 'string' ? status.pluginVersion : ''
      var accountList = status && Array.isArray(status.accountList) ? status.accountList : []
      var models = provider && Array.isArray(provider.models) ? provider.models : []
      var providerBaseURL = provider && typeof provider.baseURL === 'string' ? provider.baseURL : ''
      var probing = !!(provider && provider.probing === true)
      var rejectedModels = provider && Array.isArray(provider.rejectedModels) ? provider.rejectedModels : []
      var unknownModels = provider && Array.isArray(provider.unknownModels) ? provider.unknownModels : []
      var verifyModels = !!(provider && provider.verifyModels === true)

      var importable = []
      var needsKeyRealms = []
      var needsKeyCount = 0
      if (detected) {
        for (var i = 0; i < detected.length; i += 1) {
          var entry = detected[i]
          if (!entry) continue
          if (entry.valid === true) importable.push(entry)
          if (entry.needsKey === true) {
            needsKeyCount += 1
            if (typeof entry.realm === 'string' && entry.realm && needsKeyRealms.indexOf(entry.realm) < 0) {
              needsKeyRealms.push(entry.realm)
            }
          }
        }
      }

      function statCell(label, value) {
        return h(
          'div',
          { style: S.statCell },
          h('div', { style: S.statLabel }, label),
          h('div', { style: S.statValue, title: value }, value),
        )
      }

      function renderTable() {
        var header = h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { style: S.th }, '昵称 / 文件'),
            h('th', { style: S.th }, '区域'),
            h('th', { style: S.th }, '状态'),
            h('th', { style: S.th }, '剩余有效期'),
            h('th', { style: merge(S.th, { textAlign: 'right' }) }, '操作'),
          ),
        )

        var rows = detected.map(function (item, index) {
          var rowState = credentialState(item)
          var toneColor = TONE_COLOR[rowState.tone] || COLOR.labelTertiary
          var importBusy = busy === 'import' && state.importing === item.path
          var importDisabled = busy !== null || item.valid !== true
          return h(
            'tr',
            { key: typeof item.path === 'string' ? item.path : 'credential-' + index },
            h(
              'td',
              { style: S.td },
              h('div', { style: S.nick }, nicknameOf(item)),
              h('div', { style: S.file }, typeof item.file === 'string' ? item.file : ''),
            ),
            h('td', { style: S.td }, regionOf(item)),
            h(
              'td',
              { style: S.td },
              h(
                'span',
                {
                  style: merge(S.badge, { color: toneColor }),
                  title: typeof item.error === 'string' ? item.error : undefined,
                },
                rowState.label,
              ),
            ),
            h('td', { style: S.td, title: expiryTitle(item) }, remainingText(item)),
            h(
              'td',
              { style: merge(S.td, { textAlign: 'right' }) },
              button(importBusy ? '导入中…' : '导入', function () {
                importOne(item)
              }, {
                small: true,
                disabled: importDisabled,
                busy: importBusy,
                title: item.valid === true
                  ? '导入 ' + (typeof item.file === 'string' ? item.file : '这条凭据')
                  : (typeof item.error === 'string' && item.error ? item.error : '此凭据不可导入'),
              }),
            ),
          )
        })

        return h(
          'div',
          { style: S.tableWrap },
          h('table', { style: S.table }, header, h('tbody', null, rows)),
        )
      }

      function renderScan() {
        if (!detected) {
          return h(
            'section',
            { style: S.section },
            h('div', { style: S.sectionTitle }, '桌面客户端凭据'),
            h(
              'p',
              { style: S.hint },
              '尚未扫描。点击「扫描桌面客户端」，卡片会以只读方式读取本机 WorkBuddy 桌面客户端的登录凭据；',
              '导入只会在你点击「导入」后发生。',
            ),
          )
        }

        if (detected.length === 0) {
          return h(
            'section',
            { style: S.section },
            h('div', { style: S.sectionTitle }, '桌面客户端凭据'),
            h(
              'p',
              { style: S.hint },
              '未发现桌面客户端凭据。请确认 WorkBuddy 桌面客户端已登录，然后重新扫描。',
            ),
          )
        }

        return h(
          'section',
          { style: S.section },
          h(
            'div',
            { style: S.sectionHead },
            h(
              'div',
              null,
              h('div', { style: S.sectionTitle }, '桌面客户端凭据'),
              h(
                'div',
                { style: { fontSize: '11px', color: COLOR.labelTertiary } },
                '共 ' + detected.length + ' 条，其中 ' + importable.length + ' 条可导入',
              ),
            ),
            importable.length > 0
              ? button(
                  busy === 'import' && state.importing === '*' ? '导入中…' : '全部导入（' + importable.length + '）',
                  importAll,
                  {
                    primary: true,
                    disabled: busy !== null,
                    busy: busy === 'import' && state.importing === '*',
                    title: '导入全部可导入的凭据',
                  },
                )
              : null,
          ),
          needsKeyCount > 0
            ? h(
                'div',
                { style: S.warnBox },
                h(
                  'p',
                  { style: S.warnText },
                  needsKeyCount + ' 条凭据已加密，需要先从桌面客户端回收 at-rest 密钥才能导入。',
                  '回收只把密钥读进网关内存，不会写回桌面客户端文件。',
                ),
                h(
                  'div',
                  null,
                  button(busy === 'recover' ? '回收中…' : '回收密钥', function () {
                    recoverKey(needsKeyRealms)
                  }, {
                    primary: true,
                    disabled: busy !== null,
                    busy: busy === 'recover',
                  }),
                ),
              )
            : null,
          renderTable(),
        )
      }

      /**
       * Persisted accounts. This is the answer to "do I have to scan again
       * every time?": no — the gateway loads this directory on start, so the
       * card states the fact and names the one-time nature of the import.
       */
      function renderAccounts() {
        if (accountList.length === 0) {
          return h(
            'section',
            { style: S.section },
            h('div', { style: S.sectionTitle }, '已入库账号'),
            h(
              'p',
              { style: S.hintBox },
              '还没有导入账号。完成一次「扫描桌面客户端 → 导入」后，账号会保存在网关数据目录；',
              '之后每次启动 DSH，插件都会自动拉起网关并加载这些账号，',
              '不需要重复扫描或导入。只有换账号、或凭据过期时才需要再做一次。',
            ),
          )
        }

        var rows = accountList.map(function (account, index) {
          var nickname = account && typeof account.nickname === 'string' && account.nickname
            ? account.nickname
            : (account && typeof account.uid8 === 'string' ? account.uid8 : '账号' + (index + 1))
          var uid = account && typeof account.uid8 === 'string' ? account.uid8 : ''
          var realmName = account && typeof account.realm === 'string' && account.realm ? account.realm : '—'
          var usable = account && account.ready === true
          var expiry = account && typeof account.expiresIn === 'string' && account.expiresIn
            ? account.expiresIn
            : (account && account.expiresAt ? '到 ' + new Date(account.expiresAt * 1000).toLocaleDateString('zh-CN') : '未知')
          return h(
            'div',
            { key: uid !== '' ? uid : 'account-' + index, style: S.listRow },
            h(
              'div',
              { style: S.listMain },
              h('div', { style: S.listTitle }, nickname),
              h('div', { style: S.listMeta }, (uid || '—') + ' · ' + realmName),
            ),
            h(
              'div',
              { style: S.listSide },
              h('span', { style: { color: usable ? COLOR.success : COLOR.warning } }, usable ? '可用' : '不可用'),
              h('div', null, expiry),
            ),
          )
        })

        return h(
          'section',
          { style: S.section },
          h(
            'div',
            { style: S.sectionHead },
            h(
              'div',
              null,
              h('div', { style: S.sectionTitle }, '已入库账号（' + accountList.length + '）'),
              h(
                'div',
                { style: { fontSize: '11px', color: COLOR.labelTertiary } },
                '已持久化，DSH 重启后自动加载，无需重复扫描/导入',
              ),
            ),
          ),
          h('div', { style: S.listBox }, rows),
        )
      }

      /** The model catalog this provider currently advertises to DSH. */
      function renderModels() {
        if (models.length === 0) return null

        var rows = models.map(function (model, index) {
          var id = model && typeof model.id === 'string' ? model.id : 'model-' + index
          var name = model && typeof model.name === 'string' && model.name ? model.name : id
          var tags = []
          tags.push(h('span', { key: 'ctx', style: S.tag }, formatTokens(model.contextWindow) + ' 上下文'))
          if (modelHasImage(model)) tags.push(h('span', { key: 'img', style: S.tag }, '图片输入'))
          if (model && model.reasoning === true) tags.push(h('span', { key: 'think', style: S.tag }, '推理'))
          if (typeof model.maxTokens === 'number') tags.push(h('span', { key: 'out', style: S.tag }, formatTokens(model.maxTokens) + ' 输出'))
          return h(
            'div',
            { key: id, style: S.modelRow },
            h(
              'div',
              { style: S.listMain },
              h('div', { style: S.listTitle, title: name }, name),
              h('div', { style: S.listMeta, title: id }, id),
            ),
            h('div', { style: S.modelTags }, tags),
          )
        })

        return h(
          'section',
          { style: S.section },
          h(
            'div',
            { style: S.sectionHead },
            h(
              'div',
              null,
              h('div', { style: S.sectionTitle }, '可用模型（' + models.length + '）' + (probing ? ' · 验证中…' : '')),
              h(
                'div',
                { style: { fontSize: '11px', color: COLOR.labelTertiary } },
                verifyModels
                  ? '启动与刷新时会逐个做一次极小请求，只暴露当前出口真正可用的模型'
                  : '模型连通性验证已关闭（verifyModels=false）',
                '；在对话的模型选择器里选「WorkBuddy Hub / 模型名」。',
              ),
            ),
            h('span', { style: S.chip }, 'provider: workbuddy-hub'),
          ),
          h('div', { style: S.modelsBox }, rows),
          rejectedModels.length > 0 || unknownModels.length > 0
            ? h(
                'details',
                { style: S.hintBox },
                h(
                  'summary',
                  { style: { cursor: 'pointer' } },
                  '验证结果：过滤 ' + rejectedModels.length + ' 个不可用' +
                    (unknownModels.length > 0 ? '，' + unknownModels.length + ' 个暂无法确认（保留）' : ''),
                ),
                rejectedModels.length > 0
                  ? h(
                      'div',
                      { style: { marginTop: '6px' } },
                      h('div', { style: { fontWeight: 500 } }, '当前出口不可用（已从选择器移除）：'),
                      rejectedModels.map(function (row) {
                        return h(
                          'div',
                          { key: 'rejected-' + row.id, style: S.listMeta },
                          (row.id || '') + ' — ' + (row.reason || 'unavailable'),
                        )
                      }),
                    )
                  : null,
                unknownModels.length > 0
                  ? h(
                      'div',
                      { style: { marginTop: '6px' } },
                      h('div', { style: { fontWeight: 500 } }, '暂无法确认（保留在选择器中）：'),
                      unknownModels.map(function (row) {
                        return h(
                          'div',
                          { key: 'unknown-' + row.id, style: S.listMeta },
                          (row.id || '') + (row.reason ? ' — ' + row.reason : ''),
                        )
                      }),
                    )
                  : null,
              )
            : null,
        )
      }

      /** Minimal, actionable DSH wiring instructions. */
      function renderConfigHelp() {
        function code(text) {
          return h('span', { style: S.code }, text)
        }
        return h(
          'section',
          { style: S.section },
          h('div', { style: S.sectionTitle }, '在 DSH 中接入（简要）'),
          h(
            'div',
            { style: S.configBox },
            h(
              'div',
              null,
              '① 打开对话输入框的模型选择器，选择 ',
              code('WorkBuddy Hub'),
              ' 下的模型即可；',
              '插件已自动注册 provider ',
              code('workbuddy-hub'),
              '，不需要再改 ',
              code('settings.yaml'),
              '。',
            ),
            h(
              'div',
              null,
              '② 网关地址 ',
              code(providerBaseURL || 'http://127.0.0.1:8799/v1'),
              '（仅本机回环，OpenAI 兼容）。',
            ),
            h(
              'div',
              null,
              '③ 导入账号或登录态更新后模型目录会自动刷新；若模型选择器仍未出现，点上方「刷新」或重启 DSH。',
            ),
            h(
              'div',
              null,
              '④ 出口（区域）会按已导入账号自动切换；设置 → 模型 页里能看到 ',
              code('WorkBuddy Hub'),
              ' 这一行，专用配置就在本页（模型页的编辑按钮不提供本插件的字段）。',
            ),
            h(
              'div',
              null,
              '⑤ 卸载：',
              code('dsh plugin --profile desktop remove dsh-workbuddy-hub'),
              '，再按需删除数据目录 ',
              code('$DSH_HOME/workbuddy-hub'),
              '。',
            ),
          ),
        )
      }

      // --------------------------------------------------------------- layout

      return h(
        'div',
        {
          style: S.root,
          'aria-busy': busy !== null ? 'true' : 'false',
          'data-plugin': 'dsh-workbuddy-hub',
        },
        h(
          'div',
          { style: S.header },
          h(
            'div',
            { style: S.titleRow },
            h('span', { style: S.brand }, 'WorkBuddy Hub'),
            h('span', {
              'aria-hidden': 'true',
              style: merge(S.dot, { background: running ? COLOR.success : COLOR.error }),
            }),
            h('span', { style: S.gatewayText }, running
              ? gateway.attached === true
                ? '网关运行中（外部进程）'
                : '网关运行中'
              : '网关未运行'),
            modelCount !== null ? h('span', { style: S.chip }, modelCount + ' 个模型') : null,
            pluginVersion ? h('span', { style: S.chip, title: '插件版本' }, 'v' + pluginVersion) : null,
            probing ? h('span', { style: S.chip, title: '正在验证模型连通性' }, '验证模型…') : null,
            busy !== null ? h('span', { style: S.chip }, BUSY_LABEL[busy] || '处理中…') : null,
          ),
          h(
            'p',
            { style: S.subtitle },
            '把本机 WorkBuddy 桌面客户端的登录态暴露为 DSH 模型提供方；只读扫描，导入需要你确认。',
            '首次导入一次即可，之后每次启动自动加载。',
          ),
        ),

        state.error
          ? h('p', { role: 'alert', style: S.alert }, state.error)
          : null,
        state.notice
          ? h('p', { role: 'status', style: S.notice }, state.notice)
          : null,

        !running && status
          ? h(
              'div',
              { style: S.warnBox },
              h(
                'p',
                { style: S.warnText },
                '网关未运行。' + (gateway && typeof gateway.lastError === 'string' && gateway.lastError
                  ? ' ' + gateway.lastError
                  : ' 启动后即可扫描并导入账号。'),
              ),
              h('div', null, button(
                busy === 'refresh' ? '启动中…' : '启动网关',
                refresh,
                { primary: true, disabled: busy !== null, busy: busy === 'refresh' },
              )),
            )
          : null,

        h(
          'div',
          { style: S.grid },
          statCell('端口', gateway && gateway.port ? String(gateway.port) : '—'),
          statCell('账号', accountTotal + ' 个（' + accountReady + ' 可用）'),
          statCell('模型', modelCount !== null ? modelCount + ' 个' : '—'),
          statCell('区域', realmLabel(realm)),
        ),

        h(
          'div',
          { style: S.actions },
          button(busy === 'scan' ? '扫描中…' : '扫描桌面客户端', function () {
            scan(null)
          }, { primary: true, disabled: busy !== null, busy: busy === 'scan' }),
          button(busy === 'refresh' ? '刷新中…' : '刷新', refresh, {
            disabled: busy !== null,
            busy: busy === 'refresh',
          }),
          button(busy === 'restart' ? '重启中…' : '重启网关', restart, {
            disabled: busy !== null,
            busy: busy === 'restart',
          }),
        ),

        renderScan(),
        renderAccounts(),
        renderModels(),
        renderConfigHelp(),

        h(
          'p',
          { style: S.footer },
          '只支持扫描本机桌面客户端；令牌不会写入插件的任何文件；网关数据目录 ',
          h('span', { style: { fontFamily: COLOR.mono } }, '$DSH_HOME/workbuddy-hub'),
          '。',
        ),
      )
    }

    // ---------------------------------------------------------------- plugin

    /**
     * Register the card under the Settings panel's `settings.section` seat.
     *
     * `ctx.slots.inject` waits for the host to declare the seat, so on a host
     * line that does not offer it this plugin stays silent instead of throwing.
     * The callback returns the registration's disposer, which Cordis ties to
     * this fiber.
     */
    function apply(ctx) {
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'workbuddy-hub',
            order: 7,
            label: function () {
              return 'WorkBuddy Hub'
            },
            inject: function () {
              return { call: callApi }
            },
          },
          WorkBuddyHubSection,
        )
      })
    }

    module.exports = {
      name: 'dsh-workbuddy-hub-client',
      inject: ['slots'],
      apply: apply,
    }

    return module.exports
  },
})
