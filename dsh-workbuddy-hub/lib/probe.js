/**
 * Model-catalog connectivity validation.
 *
 * The bundled gateway advertises one catalog for its active realm, but not
 * every id is actually serviceable there: a private (`appaiwork`) deployment
 * answers some ids with `11102 model unavailable` and returns
 * "only available on the domestic/international gateway" for others. The DSH
 * model picker rendered all of them, so a user could pick a model that was
 * guaranteed to fail on the first turn.
 *
 * This module probes every advertised model with one tiny real request and
 * reports which ids answered. The plugin keeps the last known-good list on disk
 * and only advertises models that passed (or could not be proven broken).
 *
 * Classification is deliberately conservative:
 *
 * - 2xx                         → available
 * - 400 / 404                   → unavailable (model-level refusal)
 * - 429 / 5xx / network / timeout → UNKNOWN, kept (a temporary quota or a
 *   flaky gateway is not evidence that the model is gone; dropping it would
 *   hide a working model until the next successful probe)
 * - 401 / 403                   → UNKNOWN, kept (credential state is shared by
 *   every model; emptying the picker would be worse than an honest error)
 *
 * @module dsh-workbuddy-hub/probe
 */

/** Tiny request: enough to prove routing, small enough to be nearly free. */
const PROBE_MAX_TOKENS = 8

/** How many model probes may be in flight at once. */
const PROBE_CONCURRENCY = 4

/** Per-model ceiling; a model that hangs this long is UNKNOWN and kept. */
const PROBE_TIMEOUT_MS = 12_000

/** Overall budget for one validation pass; remaining models stay UNKNOWN. */
const PROBE_TOTAL_MS = 60_000

/**
 * Extract the provider's own message from an error response without echoing
 * request bodies.
 *
 * @param {unknown} json
 * @returns {string}
 */
export function probeFailureText(json) {
  const payload = json !== null && typeof json === 'object' ? json : {}
  const error = payload.error
  const candidate =
    (error !== null && typeof error === 'object' ? error.message ?? error.code : undefined)
    ?? payload.msg
    ?? payload.message
  const text = typeof candidate === 'string' ? candidate.trim() : ''
  return text.slice(0, 240)
}

/**
 * Probe one model id.
 *
 * @param {{ request: Function }} gateway
 * @param {{ id: string }} entry
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ id: string, available: boolean, uncertain?: boolean, status?: number, reason?: string }>}
 */
async function probeOne(gateway, entry, signal) {
  let response
  try {
    response = await gateway.request('/v1/chat/completions', {
      method: 'POST',
      body: {
        model: entry.id,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: PROBE_MAX_TOKENS,
        stream: false,
      },
      timeoutMs: PROBE_TIMEOUT_MS,
      signal,
    })
  } catch (error) {
    return {
      id: entry.id,
      available: true,
      uncertain: true,
      reason: error instanceof Error ? error.message : String(error),
    }
  }

  const status = Number(response?.status)
  if (Number.isInteger(status) && status >= 200 && status < 300) {
    return { id: entry.id, available: true, status }
  }
  if (status === 400 || status === 404) {
    return {
      id: entry.id,
      available: false,
      status,
      reason: probeFailureText(response?.json) || `HTTP ${status}`,
    }
  }
  return {
    id: entry.id,
    available: true,
    uncertain: true,
    status,
    reason: probeFailureText(response?.json) || `HTTP ${status}`,
  }
}

/**
 * Probe every model entry and split the catalog.
 *
 * @param {{
 *   gateway: { request: Function },
 *   entries: readonly { id: string }[],
 *   concurrency?: number,
 *   totalMs?: number,
 * }} options
 * @returns {Promise<{
 *   available: object[],
 *   rejected: { id: string, reason: string, status?: number }[],
 *   unknown: { id: string, reason?: string }[],
 * }>}
 */
export async function probeModelAvailability({ gateway, entries, concurrency = PROBE_CONCURRENCY, totalMs = PROBE_TOTAL_MS }) {
  const list = Array.isArray(entries) ? [...entries] : []
  const results = new Array(list.length)
  let cursor = 0

  const began = Date.now()
  async function worker() {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= list.length) return
      if (Date.now() - began > totalMs) {
        results[index] = {
          id: list[index].id,
          available: true,
          uncertain: true,
          reason: 'validation budget exhausted',
        }
        continue
      }
      results[index] = await probeOne(gateway, list[index])
    }
  }

  const workers = Math.max(1, Math.min(concurrency, list.length))
  await Promise.all(Array.from({ length: workers }, () => worker()))

  const available = []
  const rejected = []
  const unknown = []
  for (let index = 0; index < list.length; index += 1) {
    const result = results[index] ?? {
      id: list[index].id,
      available: true,
      uncertain: true,
      reason: 'not probed',
    }
    if (!result.available) {
      rejected.push({ id: result.id, reason: result.reason ?? 'unavailable', status: result.status })
    } else if (result.uncertain === true) {
      unknown.push({ id: result.id, reason: result.reason })
      available.push(list[index])
    } else {
      available.push(list[index])
    }
  }

  return { available, rejected, unknown }
}
