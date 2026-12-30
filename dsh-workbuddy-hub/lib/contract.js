/**
 * Shared constants and wire vocabulary between the host half (`lib/*.js`) and
 * the browser half (`client/client.js`).
 *
 * The browser bundle is hand-written and cannot import this module at runtime,
 * so the client repeats the three string constants below. Keep both sides in
 * sync when either changes — the API contract is the only thing that couples
 * the two halves.
 *
 * @module dsh-workbuddy-hub/contract
 */

/** Cordis plugin name exported by `lib/index.js`. */
export const PLUGIN_NAME = 'workbuddy-hub'

/** Provider route registered with the DSH LLM seam. */
export const PROVIDER_ID = 'workbuddy-hub'

/** Name shown in the DSH model picker. */
export const PROVIDER_DISPLAY_NAME = 'WorkBuddy Hub'

/** Same-origin prefix for the settings card's HTTP routes. */
export const API_PREFIX = '/dsh-workbuddy-hub/api'

/** Gateway listen port. Loopback only; override with WORKBUDDY_HUB_PORT. */
export const DEFAULT_PORT = 8799

/** URL paths the settings card calls, relative to {@link API_PREFIX}. */
export const ENDPOINTS = Object.freeze({
  status: '/status',
  scan: '/scan',
  recoverKey: '/recover-key',
  import: '/import',
  refresh: '/refresh',
  restart: '/restart',
})

/**
 * One credential the bundled gateway found in the desktop client's auth
 * directory. Mirrors `wb_accounts.scan_desktop_credentials()`; tokens are
 * never part of this shape.
 *
 * @typedef {object} DetectedCredential
 * @property {string} path        Absolute path of the `.info` file. The card
 *                                never renders the full path, only `file`.
 * @property {string} file        Basename, shown in the card.
 * @property {string} realm       Effective realm id (`workbuddy`, `appaiwork`, ...).
 * @property {string} realmName   Human name of the realm.
 * @property {string} domain      Upstream domain the token belongs to.
 * @property {boolean} readable   File parsed as JSON.
 * @property {boolean} valid      A usable access token was recovered.
 * @property {boolean} encrypted  Token is a `$wbEncrypted` envelope.
 * @property {boolean} needsKey   Encrypted with no recovered at-rest key.
 * @property {string} uid         Account uid (may be empty).
 * @property {string} nickname    Account nickname (may be empty).
 * @property {number} expiresAt   Unix seconds; 0 when unknown.
 * @property {string|null} expiresIn Humanised remaining life, e.g. "338 days".
 * @property {string} error       Diagnostic when not importable.
 */

/**
 * `POST /status` and `POST /scan` payloads share this gateway snapshot.
 *
 * @typedef {object} GatewayStatus
 * @property {boolean} running      A gateway answers `/health` on the port.
 * @property {boolean} attached     True when the plugin did not spawn it.
 * @property {number} port
 * @property {string|null} python   Interpreter used (null when attached).
 * @property {number|null} pid      Child pid (null when attached).
 * @property {number|null} startedAt Unix ms of this boot.
 * @property {string|null} lastError
 * @property {string[]} log         Tail of the gateway's stdout/stderr.
 * @property {boolean} owned        Synonym of !attached, kept for clarity.
 */

/**
 * Uniform response envelope for every route. `ok:false` always carries
 * `error` with a human-readable, credential-free message.
 *
 * @typedef {object} ApiResponse
 * @property {boolean} ok
 * @property {string} [error]
 */

export {}
