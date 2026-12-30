/**
 * Map the gateway's OpenAI-shaped `/v1/models` catalog onto pi-ai `Model`
 * descriptors (see `docs/PLUGIN-SPEC.md` §4.3).
 *
 * The gateway emits a rich, convention-heavy entry (several spellings of every
 * capability). Everything here is defensive: a single malformed entry must not
 * cost the user the whole catalog, so an entry that cannot produce a valid
 * `id` is skipped rather than thrown.
 *
 * @module dsh-workbuddy-hub/models
 */

/** No per-token pricing is knowable for a subscription quota; report zero. */
const NO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

/** High-but-safe context estimate when the gateway omits (or mis-types) it. */
const FALLBACK_CONTEXT_WINDOW = 1_000_000

/** Default output ceiling when the gateway omits the real one. */
const FALLBACK_MAX_TOKENS = 32_768

/** pi-ai api id for the OpenAI-compatible chat-completions protocol. */
const OPENAI_COMPLETIONS_API = 'openai-completions'

/**
 * A finite, positive whole number, or `undefined`.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function positiveInteger(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return Math.floor(value)
}

/**
 * The non-empty, de-duplicated reasoning tiers an entry advertises.
 *
 * @param {Record<string, unknown>} entry
 * @returns {string[]}
 */
function reasoningEfforts(entry) {
  const raw = entry.reasoning_efforts
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const efforts = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const effort = value.trim()
    if (effort === '' || seen.has(effort)) continue
    seen.add(effort)
    efforts.push(effort)
  }
  return efforts
}

/**
 * Convert one gateway model entry into a pi-ai `Model`, or `undefined` when it
 * cannot be represented.
 *
 * @param {unknown} entry
 * @param {{ baseURL?: string, providerId?: string }} context
 * @returns {object | undefined}
 */
function toPiModel(entry, context) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return undefined
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  if (id === '') return undefined

  const contextWindow = positiveInteger(entry.context_length) ?? FALLBACK_CONTEXT_WINDOW
  const maxTokens = positiveInteger(entry.max_output_tokens)
    ?? Math.min(contextWindow, FALLBACK_MAX_TOKENS)
  const hasImage = Array.isArray(entry.input_modalities) && entry.input_modalities.includes('image')
  const efforts = reasoningEfforts(entry)
  const reasoning = efforts.length > 0
  const name = typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : id

  /** @type {Record<string, unknown>} */
  const model = {
    id,
    name,
    api: OPENAI_COMPLETIONS_API,
    provider: typeof context.providerId === 'string' ? context.providerId : '',
    baseUrl: typeof context.baseURL === 'string' ? context.baseURL : '',
    input: hasImage ? ['text', 'image'] : ['text'],
    cost: { ...NO_COST },
    contextWindow,
    maxTokens,
    reasoning,
    // Always stated explicitly (true or false): pi-ai treats an absent flag as
    // "unknown" and would let a caller select a tier this model cannot serve.
    compat: { supportsReasoningEffort: reasoning },
  }
  if (reasoning) {
    model.thinkingLevelMap = Object.fromEntries(efforts.map((effort) => [effort, effort]))
  }
  return model
}

/**
 * Map every valid entry, preserving order and keeping only the first model per
 * id (the gateway can advertise the same id through several realms).
 *
 * @param {unknown} entries
 * @param {{ baseURL?: string, providerId?: string }} [context]
 * @returns {object[]}
 */
export function toPiModels(entries, context = {}) {
  if (!Array.isArray(entries)) return []
  const seen = new Set()
  const models = []
  for (const entry of entries) {
    const model = toPiModel(entry, context)
    if (model === undefined || seen.has(model.id)) continue
    seen.add(model.id)
    models.push(model)
  }
  return models
}

/**
 * Compact projection of the pi-ai catalog, for the settings card / status
 * payload. Only display-relevant fields cross this boundary.
 *
 * @param {unknown} piModels
 * @returns {Array<{ id: string, name: string, input: string[], contextWindow: number, maxTokens: number, reasoning: boolean }>}
 */
export function summarizeModels(piModels) {
  if (!Array.isArray(piModels)) return []
  return piModels.map((model) => {
    const source = model !== null && typeof model === 'object' ? model : {}
    const input = Array.isArray(source.input)
      ? source.input.filter((value) => typeof value === 'string')
      : ['text']
    return {
      id: typeof source.id === 'string' ? source.id : '',
      name: typeof source.name === 'string' ? source.name : '',
      input,
      contextWindow: positiveInteger(source.contextWindow) ?? 0,
      maxTokens: positiveInteger(source.maxTokens) ?? 0,
      reasoning: source.reasoning === true,
    }
  })
}
