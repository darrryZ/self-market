/**
 * HTTP routes behind the settings card (see `docs/PLUGIN-SPEC.md` §4.5).
 *
 * Six exact routes under `API_PREFIX`; every one of them:
 *
 * - answers only a loopback caller (`req.socket.remoteAddress`) AND a request
 *   that came from a browser on this machine (see
 *   {@link isTrustedBrowserRequest}), because the card is same-origin but the
 *   routes also spend real credentials;
 * - answers in a uniform JSON envelope (`{ ok:true, ... }` /
 *   `{ ok:false, error }`);
 * - bounds the request body at 64 KiB and rejects malformed JSON with 400.
 *
 * `/status` accepts both GET and POST (the card uses POST; GET stays for simple
 * curl checks), every other route is POST-only and answers 405 otherwise.
 *
 * @module dsh-workbuddy-hub/routes
 */

import {
  API_PREFIX,
  ENDPOINTS,
  PROVIDER_DISPLAY_NAME,
  PROVIDER_ID,
} from './contract.js'
import { isLoopbackAddress, redactSecrets } from './gateway.js'

/** Request bodies are tiny: a path, a realm, `{ all: true }`. */
const MAX_BODY_BYTES = 64 * 1024

/** Hard cap for an error message echoed to the browser. */
const MAX_ERROR_CHARS = 400

/** Thrown when a request body exceeds {@link MAX_BODY_BYTES}. */
class BodyTooLargeError extends Error {}

/** Thrown when a request body is not a JSON object. */
class InvalidBodyError extends Error {}

/** Thrown when a syntactically valid body is missing a required field. */
class BadRequestError extends Error {}

/** Hostnames a same-machine browser may legitimately use to reach this server. */
const TRUSTED_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1'])

/**
 * The one message used for every host/origin/forwarding rejection. Header
 * values are deliberately never echoed: they are attacker-controlled input.
 */
const UNTRUSTED_ORIGIN = 'untrusted origin'

/**
 * @param {string} hostname
 * @returns {boolean}
 */
function isTrustedHostname(hostname) {
  const value = hostname.toLowerCase()
  if (TRUSTED_HOSTNAMES.has(value)) return true
  // Any 127.0.0.0/8 address is loopback on this machine.
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)
}

/**
 * Parse an HTTP authority (`Host`) into hostname + port, without trusting or
 * echoing it.
 *
 * @param {unknown} value
 * @returns {{ hostname: string, port: string } | null}
 */
function parseAuthority(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (raw === '') return null
  // A bare IPv6 loopback is technically not a valid authority, but Node's
  // header parser does not stop a client from sending it.
  if (raw === '::1') return { hostname: '::1', port: '' }
  if (raw.startsWith('[')) {
    const close = raw.indexOf(']')
    if (close === -1) return null
    const hostname = raw.slice(1, close)
    const rest = raw.slice(close + 1)
    if (hostname === '') return null
    if (rest === '') return { hostname, port: '' }
    if (!rest.startsWith(':')) return null
    const port = rest.slice(1)
    if (!/^\d{1,5}$/.test(port)) return null
    return { hostname, port }
  }
  const firstColon = raw.indexOf(':')
  const lastColon = raw.lastIndexOf(':')
  if (firstColon !== lastColon) return null // bare IPv6 without brackets
  if (lastColon === -1) return { hostname: raw, port: '' }
  const hostname = raw.slice(0, lastColon)
  const port = raw.slice(lastColon + 1)
  if (hostname === '' || !/^\d{1,5}$/.test(port)) return null
  return { hostname, port }
}

/**
 * Parse a browser `Origin` header. Only http(s) origins are meaningful here.
 *
 * @param {unknown} value
 * @returns {{ hostname: string, port: string } | null}
 */
function parseOrigin(value) {
  if (typeof value !== 'string') return null
  if (value.trim() === '' || value.trim().toLowerCase() === 'null') return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  let hostname = url.hostname.toLowerCase()
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1)
  const port = url.port !== '' ? url.port : (url.protocol === 'https:' ? '443' : '80')
  return { hostname, port }
}

/**
 * Compare an `Origin` authority with the `Host` authority.
 *
 * Same-machine DSH serves on `127.0.0.1:<port>` (or `localhost:<port>`), so a
 * same-origin fetch repeats exactly that authority. The default-port fallback
 * keeps a port-less `Host`/`Origin` pair equal instead of failing on a
 * superficial `:"80"` difference.
 *
 * @param {{ hostname: string, port: string }} origin
 * @param {{ hostname: string, port: string }} host
 * @returns {boolean}
 */
function sameAuthority(origin, host) {
  if (origin.hostname !== host.hostname) return false
  return origin.port === (host.port === '' ? '80' : host.port)
}

/**
 * Second gate behind the socket loopback check: refuse requests that did not
 * come from a browser page served by this very instance.
 *
 * WHY THIS EXISTS. `req.socket.remoteAddress` proves only that the TCP peer is
 * on this machine — and a local tunnel/reverse-proxy client (for example a
 * phone-access tunnel) is exactly such a peer. Without the checks below, a
 * remote caller reaching the tunnel would look like loopback and could import
 * the desktop client's credentials. A real same-origin browser request carries:
 *
 * - `Host` naming the loopback authority the page was loaded from;
 * - the same authority in `Origin` (POSTs always send it; same-origin requests
 *   still produce one);
 * - no `Forwarded` / `X-Forwarded-For` (a tunneling proxy adds those);
 * - `Sec-Fetch-Site: same-origin` (or `none` for a direct navigation, which
 *   these JSON routes never are, but `none` is harmless).
 *
 * These headers are forgeable by any LOCAL program — this is not
 * authentication, it closes the remote-via-tunnel hole, not a local one.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
function isTrustedBrowserRequest(req) {
  const headers = req?.headers ?? {}
  if (headers.forwarded !== undefined || headers['x-forwarded-for'] !== undefined) {
    return { ok: false, error: UNTRUSTED_ORIGIN }
  }
  const host = parseAuthority(headers.host)
  if (host === null || !isTrustedHostname(host.hostname)) {
    return { ok: false, error: UNTRUSTED_ORIGIN }
  }
  if (headers.origin !== undefined) {
    const origin = parseOrigin(headers.origin)
    if (origin === null || !sameAuthority(origin, host)) {
      return { ok: false, error: UNTRUSTED_ORIGIN }
    }
  }
  const fetchSite = headers['sec-fetch-site']
  if (fetchSite !== undefined) {
    if (typeof fetchSite !== 'string') return { ok: false, error: UNTRUSTED_ORIGIN }
    const value = fetchSite.trim().toLowerCase()
    if (value !== 'same-origin' && value !== 'none') {
      return { ok: false, error: UNTRUSTED_ORIGIN }
    }
  }
  return { ok: true }
}

/**
 * Strip paths and credential material from an error message before it is
 * returned to the browser.
 *
 * @param {unknown} error
 * @returns {string}
 */
function safeMessage(error) {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  let text = redactSecrets(raw)
  // Absolute paths say where the user installed things; they are not part of
  // the contract and can carry account ids in file names.
  text = text.replace(/[A-Za-z]:\\(?:[^\\\s"'<>|]+\\)*[^\s"'<>|]*/g, '<path>')
  text = text.replace(/\/(?:[^\s/"']+\/)+[^\s/"']+/g, '<path>')
  const trimmed = text.trim()
  return trimmed === '' ? 'internal error' : trimmed.slice(0, MAX_ERROR_CHARS)
}

/**
 * Write a JSON response.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {object} body
 * @param {Record<string, string>} [extraHeaders]
 */
function writeJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body)
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  }
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, headers)
  } else {
    res.statusCode = status
    if (typeof res.setHeader === 'function') {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
    }
  }
  res.end(payload)
}

/**
 * Read and parse a JSON request body.
 *
 * An empty body is `{}`: the card's status/refresh/restart calls legitimately
 * carry nothing.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      callback(value)
    }
    req.on('data', (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > MAX_BODY_BYTES) {
        finish(reject, new BodyTooLargeError())
        // Drain the rest so the response can still be written.
        req.resume?.()
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (settled) return
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        finish(resolve, {})
        return
      }
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        finish(reject, new InvalidBodyError())
        return
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(reject, new InvalidBodyError())
        return
      }
      finish(resolve, parsed)
    })
    req.on('error', (error) => finish(reject, error))
  })
}

/**
 * Optional realm argument: absent/null is fine, anything else must be a string.
 *
 * @param {Record<string, unknown>} body
 * @returns {string | undefined}
 */
function optionalRealm(body) {
  const realm = body.realm
  if (realm === undefined || realm === null) return undefined
  if (typeof realm !== 'string') throw new BadRequestError('realm must be a string')
  const trimmed = realm.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
function countOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined
}

/**
 * Run a dependency call, capturing failure instead of letting status break.
 *
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<{ ok: true, value: T } | { ok: false, error: unknown }>}
 */
async function settle(run) {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * Register the six card routes.
 *
 * @param {{ webServer: { register: Function } }} webCtx
 * @param {{
 *   gateway: any,
 *   scan: any,
 *   adapterHandle: any,
 *   refreshModels: () => Promise<{ modelCount: number }>,
 *   getProviderState: () => object,
 *   logger?: { info?: Function, warn?: Function, error?: Function },
 * }} deps
 * @returns {() => void} disposer that unregisters every route
 */
export function registerRoutes(webCtx, deps) {
  if (!webCtx || typeof webCtx.webServer?.register !== 'function') {
    throw new Error('registerRoutes: a webServer with register() is required')
  }
  if (!deps || typeof deps !== 'object') throw new Error('registerRoutes: deps are required')
  const { gateway, scan, adapterHandle, refreshModels, getProviderState } = deps
  const syncRealm = typeof deps.syncRealm === 'function' ? deps.syncRealm : undefined
  const pluginVersion = typeof deps.pluginVersion === 'string' ? deps.pluginVersion : null
  const logger = deps.logger ?? {}

  /** @type {Array<() => void>} */
  const disposers = []

  /**
   * Best-effort provider snapshot for the status payload.
   *
   * @returns {object}
   */
  function providerSnapshot() {
    let state = {}
    try {
      state = getProviderState?.() ?? {}
    } catch (error) {
      logger.warn?.('workbuddy-hub: provider state unavailable', error)
    }
    const source = state !== null && typeof state === 'object' ? state : {}
    const models = Array.isArray(source.models) ? source.models : []
    const modelCount = countOf(source.modelCount) ?? (
      typeof adapterHandle?.modelCount === 'function' ? adapterHandle.modelCount() : models.length
    )
    return {
      id: typeof source.id === 'string' ? source.id : PROVIDER_ID,
      displayName: typeof source.displayName === 'string' ? source.displayName : PROVIDER_DISPLAY_NAME,
      baseURL: typeof source.baseURL === 'string' ? source.baseURL : (gateway?.baseURL ?? ''),
      modelCount,
      models,
      settingsNs: typeof source.settingsNs === 'string' ? source.settingsNs : null,
      directoryDeclared: source.directoryDeclared === true,
      settingsNamespace: source.settingsNamespace === true,
      settingsPresent: source.settingsPresent === true,
      settingsNamespaces: Array.isArray(source.settingsNamespaces) ? source.settingsNamespaces : [],
      settingsError: typeof source.settingsError === 'string' ? source.settingsError : null,
      verifyModels: source.verifyModels === true,
      probing: source.probing === true,
      probeRealm: typeof source.probeRealm === 'string' ? source.probeRealm : null,
      probeUpdatedAt: countOf(source.probeUpdatedAt) ?? null,
      rejectedModels: Array.isArray(source.rejectedModels) ? source.rejectedModels : [],
      unknownModels: Array.isArray(source.unknownModels) ? source.unknownModels : [],
      catalogNotifications: countOf(source.catalogNotifications) ?? 0,
    }
  }

  /**
   * Shared snapshot returned by status, refresh and restart.
   *
   * `/status` must never trigger a scan (that is the expensive, user-initiated
   * action), so this only reads `/health` and the cheap account list.
   *
   * @returns {Promise<object>}
   */
  async function statusPayload() {
    const gatewaySnapshot = gateway.snapshot()
    let accounts = { total: 0, ready: 0 }
    /** @type {object[]} */
    let accountList = []
    let realm = null
    if (gatewaySnapshot.running) {
      const [healthResult, listResult] = await Promise.all([
        settle(() => gateway.health()),
        settle(() => scan.accounts()),
      ])
      if (healthResult.ok && healthResult.value?.ok) {
        accounts = {
          total: countOf(healthResult.value?.accounts) ?? 0,
          ready: countOf(healthResult.value?.accounts_ready) ?? 0,
        }
        if (typeof healthResult.value?.realm === 'string') realm = healthResult.value.realm
      }
      if (listResult.ok && Array.isArray(listResult.value)) {
        // Persisted accounts — the card uses this to explain that an import is
        // a one-time action, not something to repeat on every DSH start.
        accountList = listResult.value
        if (!healthResult.ok) {
          accounts.total = listResult.value.length
          accounts.ready = listResult.value.filter((account) => account?.ready === true).length
        }
      } else if (!listResult.ok) {
        logger.warn?.('workbuddy-hub: account list unavailable', listResult.error)
      }
    }
    return {
      gateway: gatewaySnapshot,
      provider: providerSnapshot(),
      accounts,
      accountList,
      realm,
      pluginVersion,
    }
  }

  /**
   * Reconcile the gateway's active realm with the imported accounts, tolerating
   * failure: the action that triggered it already succeeded and the card should
   * still get its snapshot back.
   *
   * @param {string} label
   * @returns {Promise<object | undefined>}
   */
  async function runRealmSync(label) {
    if (syncRealm === undefined) return undefined
    try {
      return await syncRealm()
    } catch (error) {
      logger.warn?.(`workbuddy-hub: realm sync after ${label} failed`, error)
      return undefined
    }
  }

  /**
   * Refresh the model catalog, tolerating a failure: an import/restart already
   * succeeded and the card should still get its status snapshot back.
   *
   * @returns {Promise<number | null>}
   */
  async function refreshCatalog(label) {
    if (typeof refreshModels !== 'function') return null
    try {
      const result = await refreshModels()
      return countOf(result?.modelCount) ?? null
    } catch (error) {
      logger.warn?.(`workbuddy-hub: model refresh after ${label} failed`, error)
      return null
    }
  }

  /**
   * Wrap a business handler with the gates every route shares.
   *
   * @param {string[]} methods
   * @param {(body: Record<string, unknown>) => Promise<object | undefined>} run
   */
  function endpoint(methods, run) {
    return async (req, res) => {
      if (!methods.includes(req?.method)) {
        writeJson(res, 405, { ok: false, error: 'method not allowed' }, { Allow: methods.join(', ') })
        return
      }
      if (!isLoopbackAddress(req?.socket?.remoteAddress)) {
        writeJson(res, 403, { ok: false, error: 'loopback only' })
        return
      }
      // A local tunnel/reverse-proxy client is loopback at the socket level, so
      // the socket check alone cannot tell it apart from the DSH browser page.
      const browser = isTrustedBrowserRequest(req)
      if (!browser.ok) {
        writeJson(res, 403, { ok: false, error: browser.error })
        return
      }
      try {
        const body = req.method === 'GET' ? {} : await readJsonBody(req)
        const payload = await run(body)
        if (payload === undefined) return
        const envelope = payload !== null && typeof payload === 'object' ? payload : {}
        const { ok = true, ...rest } = envelope
        writeJson(res, 200, { ok: ok !== false, ...rest })
      } catch (error) {
        if (error instanceof BodyTooLargeError) {
          writeJson(res, 413, { ok: false, error: 'request body too large' })
          return
        }
        if (error instanceof InvalidBodyError) {
          writeJson(res, 400, { ok: false, error: 'invalid JSON body' })
          return
        }
        if (error instanceof BadRequestError) {
          writeJson(res, 400, { ok: false, error: safeMessage(error) })
          return
        }
        logger.warn?.(`workbuddy-hub: route ${req?.method} failed: ${safeMessage(error)}`)
        writeJson(res, 500, { ok: false, error: safeMessage(error) })
      }
    }
  }

  /**
   * @param {string} path
   * @param {Function} handler
   */
  function register(path, handler) {
    // DSH 0.2.2-rc.2+ defaults named WebServer routes to `auth: 'required'`,
    // which would answer 401 before our handler runs (and our handler owns
    // its own loopback + Host/Origin/Forwarded gate). Declare anonymous so the
    // pre-0.3 behavior is preserved; older hosts ignore the extra field.
    const disposer = webCtx.webServer.register({ kind: 'exact', path, handler, auth: 'anonymous' })
    if (typeof disposer === 'function') {
      disposers.push(disposer)
    } else if (disposer !== null && typeof disposer?.dispose === 'function') {
      disposers.push(() => disposer.dispose())
    }
  }

  register(
    `${API_PREFIX}${ENDPOINTS.status}`,
    endpoint(['GET', 'POST'], () => statusPayload()),
  )

  register(
    `${API_PREFIX}${ENDPOINTS.scan}`,
    endpoint(['POST'], async () => {
      await gateway.ensure()
      const result = await scan.scan()
      return {
        detected: Array.isArray(result?.detected) ? result.detected : [],
        accounts: Array.isArray(result?.accounts) ? result.accounts : [],
        poolUids: Array.isArray(result?.poolUids) ? result.poolUids : [],
        atrest: result?.atrest ?? {},
      }
    }),
  )

  register(
    `${API_PREFIX}${ENDPOINTS.recoverKey}`,
    endpoint(['POST'], async (body) => {
      const realm = optionalRealm(body)
      await gateway.ensure()
      const result = await scan.recoverKey(realm)
      if (result?.ok === false) {
        return {
          ok: false,
          error: safeMessage(result?.msg ?? 'at-rest key recovery failed'),
          atrest: result?.atrest ?? {},
        }
      }
      /** @type {Record<string, unknown>} */
      const payload = { atrest: result?.atrest ?? {} }
      if (typeof result?.keyId === 'string' && result.keyId !== '') payload.keyId = result.keyId
      if (typeof result?.msg === 'string' && result.msg !== '') payload.msg = result.msg
      return payload
    }),
  )

  register(
    `${API_PREFIX}${ENDPOINTS.import}`,
    endpoint(['POST'], async (body) => {
      const path = typeof body.path === 'string' ? body.path.trim() : ''
      const all = body.all === true
      if (path !== '' && all) {
        throw new BadRequestError('send either path or all:true, not both')
      }
      if (path === '' && !all) {
        throw new BadRequestError('path or all:true is required')
      }
      const realm = optionalRealm(body)
      await gateway.ensure()
      const result = path !== ''
        ? await scan.importOne(path)
        : await scan.importAll(realm)
      // A desktop credential can belong to a realm other than the gateway's
      // currently active exit (`appaiwork` vs the default `intl`). Without this
      // reconciliation every chat then answers 503 "no usable account for realm".
      const realmSync = await runRealmSync('import')
      const refreshedCount = await refreshCatalog('import')
      // `adapterHandle` may be absent (the host half can pass only
      // `getProviderState`); the provider snapshot is then the live truth.
      const modelCount = refreshedCount ?? providerSnapshot().modelCount
      return {
        imported: Array.isArray(result?.imported) ? result.imported : [],
        accounts: Array.isArray(result?.accounts) ? result.accounts : [],
        modelCount,
        realm: realmSync?.to ?? realmSync?.from ?? null,
        realmSwitched: realmSync?.switched === true,
      }
    }),
  )

  register(
    `${API_PREFIX}${ENDPOINTS.refresh}`,
    endpoint(['POST'], async () => {
      await gateway.ensure()
      await runRealmSync('refresh')
      await refreshCatalog('refresh')
      return statusPayload()
    }),
  )

  register(
    `${API_PREFIX}${ENDPOINTS.restart}`,
    endpoint(['POST'], async () => {
      await gateway.restart()
      await runRealmSync('restart')
      await refreshCatalog('restart')
      return statusPayload()
    }),
  )

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch (error) {
        logger.warn?.('workbuddy-hub: route disposer failed', error)
      }
    }
  }
}
