/**
 * Thin, privacy-preserving wrapper around the bundled gateway's account and
 * model endpoints.
 *
 * The settings card only ever needs a handful of fields, so every response is
 * projected through an explicit allow-list here. The gateway's own views carry
 * full account uids; that value never leaves this module — callers see `uid8`
 * only. Tokens never appear in any response or error message.
 *
 * @module dsh-workbuddy-hub/scan
 */

import { redactSecrets } from './gateway.js'

/** Length of the uid prefix the UI is allowed to see. */
const UID_PREFIX_LENGTH = 8

/** Timeouts for the gateway calls, in milliseconds. */
const TIMEOUTS = Object.freeze({
  scan: 30_000,
  recoverKey: 45_000,
  importOne: 90_000,
  importAll: 180_000,
  accounts: 15_000,
  models: 20_000,
  realm: 10_000,
})

/** @param {unknown} value */
function asString(value) {
  return typeof value === 'string' ? value : ''
}

/**
 * First eight characters of an account uid.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function uid8(value) {
  const text = typeof value === 'string' ? value : ''
  return text.slice(0, UID_PREFIX_LENGTH)
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function asPositiveNumber(value) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number) || number <= 0) return 0
  return Math.floor(number)
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function asExpiresIn(value) {
  if (typeof value === 'string' && value !== '') return value
  return null
}

/**
 * Project one `scan_desktop_credentials()` item.
 *
 * @param {unknown} raw
 * @returns {object}
 */
function toDetectedCredential(raw) {
  const item = raw !== null && typeof raw === 'object' ? raw : {}
  const path = asString(item.path)
  const file = asString(item.file) !== ''
    ? asString(item.file)
    : path.split(/[\\/]/).pop() ?? ''
  return {
    file,
    path,
    realm: asString(item.realm),
    realmName: asString(item.realmName),
    domain: asString(item.domain),
    readable: item.readable === true,
    valid: item.valid === true,
    encrypted: item.encrypted === true,
    needsKey: item.needsKey === true,
    uid8: uid8(item.uid),
    nickname: asString(item.nickname),
    expiresAt: asPositiveNumber(item.expiresAt),
    expiresIn: asExpiresIn(item.expiresIn),
    error: asString(item.error),
  }
}

/**
 * Whether the gateway would currently serve this account.
 *
 * The gateway does not publish its exact `Account.ready()` predicate in
 * `/accounts`, so this is the closest derivative of the fields it DOES publish:
 * enabled, not cooling down, and either not expired or refreshable.
 *
 * @param {Record<string, unknown>} raw
 * @returns {boolean}
 */
function deriveReady(raw) {
  if (raw.enabled === false) return false
  if (raw.inCooldown === true) return false
  const expiresAt = asPositiveNumber(raw.expiresAt)
  if (expiresAt === 0) return true
  const expiresSoon = expiresAt * 1000 <= Date.now() + 120_000
  return !expiresSoon || raw.hasRefreshToken === true
}

/**
 * Project one gateway account record onto the card's display whitelist.
 *
 * @param {unknown} raw
 * @returns {object}
 */
export function toAccountView(raw) {
  const item = raw !== null && typeof raw === 'object' ? raw : {}
  const shortUid = uid8(item.uid)
  const nickname = asString(item.nickname)
  return {
    uid8: shortUid,
    nickname: nickname !== '' ? nickname : shortUid,
    realm: asString(item.realm),
    ready: deriveReady(item),
    expiresAt: asPositiveNumber(item.expiresAt),
    expiresIn: asExpiresIn(item.expiresIn),
    source: asString(item.source),
  }
}

/**
 * Project the gateway's at-rest key status, dropping fields this plugin does
 * not need (notably the keyblob filesystem path).
 *
 * @param {unknown} raw
 * @returns {object}
 */
export function toAtrestView(raw) {
  const item = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    platform: asString(item.platform),
    huntSupported: item.huntSupported === true,
    keyblobFound: item.keyblobFound === true,
    keyId: asString(item.keyId),
    keyCached: item.keyCached === true,
    error: asString(item.error),
  }
}

/**
 * Build a readable error from a non-200 gateway answer.
 *
 * @param {{ status: number, json: any, text: string }} response
 * @param {string} operation
 * @returns {Error}
 */
function responseError(response, operation) {
  const payload = response?.json
  const candidate = payload?.error?.message ?? payload?.error ?? payload?.msg
  const detail = typeof candidate === 'string' ? redactSecrets(candidate).slice(0, 240) : ''
  const status = Number.isInteger(response?.status) ? `HTTP ${response.status}` : 'no response'
  return new Error(`${operation} failed (${status})${detail === '' ? '' : `: ${detail}`}`)
}

/**
 * Create the scan/import service.
 *
 * @param {{ gateway: { request: Function } }} deps
 */
export function createScanService({ gateway }) {
  if (!gateway || typeof gateway.request !== 'function') {
    throw new Error('createScanService: a gateway manager is required')
  }

  /**
   * One gateway call, with the transport error wrapped in the operation name.
   *
   * @param {string} path
   * @param {object} options
   * @param {string} operation
   */
  async function call(path, options, operation) {
    try {
      return await gateway.request(path, options)
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : error)
      throw new Error(`${operation} failed: ${message}`)
    }
  }

  /**
   * @param {string} path
   * @param {object} options
   * @param {string} operation
   * @returns {Promise<any>}
   */
  async function callJson(path, options, operation) {
    const response = await call(path, options, operation)
    if (response.status !== 200 || response.json === null || typeof response.json !== 'object') {
      throw responseError(response, operation)
    }
    return response.json
  }

  /**
   * `POST /accounts/import/desktop` with an empty body: read-only scan.
   *
   * @returns {Promise<{ detected: object[], accounts: object[], poolUids: string[], atrest: object }>}
   */
  async function scan() {
    const json = await callJson(
      '/accounts/import/desktop',
      { method: 'POST', body: {}, panel: true, timeoutMs: TIMEOUTS.scan },
      'desktop scan',
    )
    const detected = Array.isArray(json.detected) ? json.detected.map(toDetectedCredential) : []
    const accounts = Array.isArray(json.accounts) ? json.accounts.map(toAccountView) : []
    const poolUids = Array.isArray(json.pool_uids)
      ? json.pool_uids.map((value) => uid8(value)).filter((value) => value !== '')
      : []
    return {
      detected,
      accounts,
      poolUids,
      atrest: toAtrestView(json.atrest),
    }
  }

  /**
   * Ask the gateway to recover the desktop client's at-rest key.
   *
   * @param {string} [realm]
   * @returns {Promise<{ ok: boolean, keyId?: string, msg?: string, atrest: object }>}
   */
  async function recoverKey(realm) {
    const body = { recoverKey: true }
    if (typeof realm === 'string' && realm !== '') body.realm = realm
    const json = await callJson(
      '/accounts/import/desktop',
      { method: 'POST', body, panel: true, timeoutMs: TIMEOUTS.recoverKey },
      'key recovery',
    )
    const result = { ok: json.ok !== false, atrest: toAtrestView(json.atrest) }
    if (typeof json.keyId === 'string' && json.keyId !== '') result.keyId = json.keyId
    if (typeof json.msg === 'string' && json.msg !== '') result.msg = redactSecrets(json.msg)
    return result
  }

  /**
   * @param {any} json
   * @returns {{ imported: object[], accounts: object[] }}
   */
  function toImportResult(json) {
    return {
      imported: Array.isArray(json.imported) ? json.imported.map(toAccountView) : [],
      accounts: Array.isArray(json.accounts) ? json.accounts.map(toAccountView) : [],
    }
  }

  /**
   * Import one credential file. The realm is deliberately NOT sent: the gateway
   * derives it from the token itself, which is more accurate than any guess.
   *
   * @param {string} path
   * @param {string} [_realm] Kept for interface symmetry; intentionally unused.
   * @returns {Promise<{ imported: object[], accounts: object[] }>}
   */
  async function importOne(path, _realm) {
    if (typeof path !== 'string' || path.trim() === '') {
      throw new Error('credential path is required')
    }
    const json = await callJson(
      '/accounts/import/desktop',
      { method: 'POST', body: { path }, panel: true, timeoutMs: TIMEOUTS.importOne },
      'credential import',
    )
    return toImportResult(json)
  }

  /**
   * Import every credential the desktop scan found.
   *
   * @param {string} [realm]
   * @returns {Promise<{ imported: object[], accounts: object[] }>}
   */
  async function importAll(realm) {
    const body = { all: true }
    if (typeof realm === 'string' && realm !== '') body.realm = realm
    const json = await callJson(
      '/accounts/import/desktop',
      { method: 'POST', body, panel: true, timeoutMs: TIMEOUTS.importAll },
      'bulk import',
    )
    return toImportResult(json)
  }

  /**
   * Whitelisted account list from `GET /accounts` (panel session required).
   *
   * @returns {Promise<object[]>}
   */
  async function accounts() {
    const json = await callJson(
      // `realm=all` matters: the card is the only place a user can see the
      // persisted pool, and a current-realm-only read hid an imported account
      // whose realm differed from the (default) active one.
      '/accounts?realm=all',
      { method: 'GET', panel: true, timeoutMs: TIMEOUTS.accounts },
      'account list',
    )
    return Array.isArray(json.accounts) ? json.accounts.map(toAccountView) : []
  }

  /**
   * The gateway's current upstream exit ("realm") and the switches it offers.
   *
   * @returns {Promise<{ current: string, options: string[] }>}
   */
  async function realm() {
    const json = await callJson('/realm', { method: 'GET', timeoutMs: TIMEOUTS.realm }, 'realm read')
    return {
      current: asString(json.current),
      options: Array.isArray(json.options) ? json.options.filter((value) => typeof value === 'string') : [],
    }
  }

  /**
   * Switch the gateway's upstream exit. Requires the panel session.
   *
   * @param {string} target
   * @returns {Promise<{ ok: boolean, current: string }>}
   */
  async function setRealm(target) {
    if (typeof target !== 'string' || target.trim() === '') {
      throw new Error('realm is required')
    }
    const json = await callJson(
      '/realm',
      { method: 'POST', body: { realm: target.trim() }, panel: true, timeoutMs: TIMEOUTS.realm },
      'realm switch',
    )
    return { ok: json.ok !== false, current: asString(json.current) || target.trim() }
  }

  /**
   * Raw model entries from `GET /v1/models`.
   *
   * The endpoint normally needs no panel session (a fresh data dir has no API
   * key). A deployment that configured one from the gateway dashboard would
   * answer 401, so a single authenticated retry is attempted — the panel
   * session satisfies the gateway's key check.
   *
   * @returns {Promise<object[]>}
   */
  async function models() {
    let response = await call('/v1/models', { method: 'GET', timeoutMs: TIMEOUTS.models }, 'model list')
    if (response.status === 401) {
      response = await call(
        '/v1/models',
        { method: 'GET', panel: true, timeoutMs: TIMEOUTS.models },
        'model list',
      )
    }
    if (response.status !== 200 || response.json === null || typeof response.json !== 'object') {
      throw responseError(response, 'model list')
    }
    const data = response.json.data
    if (!Array.isArray(data)) throw new Error('model list failed: unexpected response shape')
    return data.filter((entry) => (
      entry !== null && typeof entry === 'object' && typeof entry.id === 'string' && entry.id !== ''
    ))
  }

  return { scan, recoverKey, importOne, importAll, accounts, models, realm, setRealm }
}
