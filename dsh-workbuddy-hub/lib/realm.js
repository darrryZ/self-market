/**
 * Active-realm reconciliation.
 *
 * Why this module exists (the first real-world failure):
 *
 * The bundled gateway's active upstream exit ("realm") defaults to `intl`,
 * while an imported desktop credential can belong to any realm (`appaiwork`
 * private deployments included). With a single `appaiwork` account and the
 * default `intl` exit, `/v1/models` advertises the intl catalog and every chat
 * request answers HTTP 503 "no usable account for realm 'intl'" — the provider
 * looks connected in the picker and fails on the first turn.
 *
 * The plugin has no dashboard, so nobody can click the realm switch there.
 * This module reconciles the exit with the accounts that are actually
 * imported: if the current realm has no usable account but another realm does,
 * switch to the realm with the most ready accounts, then let the caller refresh
 * the model catalog.
 *
 * It is best-effort by design: every gateway read is optional, and a switch
 * failure is reported to the caller instead of thrown, so plugin startup and
 * imports still work on a gateway old enough to lack `/realm`.
 *
 * @module dsh-workbuddy-hub/realm
 */

/**
 * @param {{
 *   scan: {
 *     realm: () => Promise<{ current: string, options: string[] }>,
 *     accounts: () => Promise<object[]>,
 *     setRealm: (realm: string) => Promise<{ ok: boolean, current: string }>,
 *   },
 *   logger?: { info?: Function, warn?: Function },
 * }} options
 * @returns {() => Promise<{
 *   switched: boolean,
 *   from: string | null,
 *   to: string | null,
 *   readyByRealm: Record<string, number>,
 *   reason?: string,
 * }>}
 */
export function createRealmSync({ scan, logger = {} }) {
  return async function syncRealm() {
    /** @type {{ switched: boolean, from: string|null, to: string|null, readyByRealm: Record<string, number>, reason?: string }} */
    const result = { switched: false, from: null, to: null, readyByRealm: {} }

    let state
    try {
      state = await scan.realm()
    } catch (error) {
      result.reason = `realm read failed: ${error instanceof Error ? error.message : String(error)}`
      return result
    }
    const current = typeof state?.current === 'string' && state.current !== '' ? state.current : null
    result.from = current
    result.to = current

    let accounts
    try {
      accounts = await scan.accounts()
    } catch (error) {
      result.reason = `account read failed: ${error instanceof Error ? error.message : String(error)}`
      return result
    }

    /** @type {Map<string, number>} */
    const readyByRealm = new Map()
    for (const account of Array.isArray(accounts) ? accounts : []) {
      if (account?.ready !== true) continue
      const realm = typeof account.realm === 'string' ? account.realm : ''
      if (realm === '') continue
      readyByRealm.set(realm, (readyByRealm.get(realm) ?? 0) + 1)
    }
    result.readyByRealm = Object.fromEntries(readyByRealm)

    if (current !== null && (readyByRealm.get(current) ?? 0) > 0) {
      return result
    }

    /** @type {{ realm: string, count: number } | undefined} */
    let target
    for (const [realm, count] of readyByRealm) {
      if (target === undefined || count > target.count) target = { realm, count }
    }
    if (target === undefined) {
      result.reason = 'no ready account in any realm'
      return result
    }
    if (target.realm === current) return result

    try {
      const switched = await scan.setRealm(target.realm)
      result.to = switched.current || target.realm
      result.switched = true
      logger.info?.(
        `workbuddy-hub: active realm switched ${current ?? '(unknown)'} -> ${result.to} `
        + `(${target.count} ready account(s) there)`,
      )
      return result
    } catch (error) {
      result.reason = `realm switch failed: ${error instanceof Error ? error.message : String(error)}`
      logger.warn?.('workbuddy-hub: active realm could not be switched', error)
      return result
    }
  }
}
