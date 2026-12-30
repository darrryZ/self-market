/**
 * Build the pi-ai adapter that serves the bundled gateway as a DSH model
 * provider (see `docs/PLUGIN-SPEC.md` §4.4).
 *
 * The gateway speaks plain OpenAI chat-completions, so the route is a thin
 * pi-ai provider. Two pieces matter:
 *
 * - `auth` is inert: the loopback gateway has no credential lifecycle, and
 *   pi-ai's ambient discovery must never manufacture one. `resolveApiKey`
 *   answers `undefined`, which the gateway accepts (its auth is off unless the
 *   user configured a key by hand).
 * - `resolveAttachments` / `resolveImageAccess` bridge DSH's durable attachment
 *   service into the pi-ai adapter. DSH hands an image turn over as an
 *   `ImageBlock` whose bytes live behind an attachment id, not inline; without
 *   these hooks the adapter rejects the whole request before the gateway is
 *   called (`UNSUPPORTED_CONTENT`: "pi-ai image input requires the durable
 *   attachment service"). The official pi-ai plugin wires the same two hooks.
 * - `profiles` is read through a REPLACEABLE map. `PiAiAdapter` snapshots the
 *   map it is handed, so a refreshed catalog publishes a NEW map identity —
 *   mutating the old one would leave the adapter serving a stale snapshot.
 *
 * `.tmp-probe/adapter-probe.mjs` exercised exactly this construction against
 * the real host packages.
 *
 * @module dsh-workbuddy-hub/adapter
 */

import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'

/**
 * Minimal static pi-ai Provider.
 *
 * DSH 0.3.0 / pi-ai 1.9.0 removed `createProvider` from the `@earendil-works/pi-ai`
 * root export; its own pi-ai adapter now builds this exact object shape
 * locally (`src/provider.ts` / `src/models.ts`). Keeping our own copy makes the
 * plugin work on both the 0.2.x and 0.3.x lines.
 */
function createLocalProvider(input) {
  return {
    id: input.id,
    name: input.name,
    ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
    auth: input.auth,
    getModels: () => input.models,
    stream: (model, context, options) => input.api.stream(model, context, options),
    streamSimple: (model, context, options) => input.api.streamSimple(model, context, options),
  }
}

/** Provider idle ceiling while one stream read is outstanding (5 minutes). */
const STREAM_IDLE_TIMEOUT_MS = 300_000

/**
 * Image-request budgets required on a resolved profile. Same values the
 * reference plugin carved out of its own measurements; the gateway is not
 * expected to reach them, they only need to be finite and generous.
 */
const IMAGE_BUDGETS = Object.freeze({
  maxRequestImageBytes: 20 * 1024 * 1024,
  requestImagePixelBudget: 2048 * 2048,
  // DSH 0.2.x read `requestImageMaxBytes`; 0.3.0's image policy reads
  // `maxImageBytes` and divides `maxRequestImageBytes` by the now-required
  // `requestImageBudgetCount` (an undefined divisor made every image budget
  // NaN). Keep both names and declare the 0.3.0 count fields explicitly.
  requestImageMaxBytes: 1024 * 1024,
  maxImageBytes: 1024 * 1024,
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
  requestImageBudgetCount: 20,
})

/**
 * The bearer token sent to the loopback gateway.
 *
 * pi-ai's openai-completions implementation REFUSES to dispatch without a
 * non-empty API key ("No API key for provider: …"), even when the endpoint is
 * an unauthenticated loopback gateway. So this route always supplies a fixed
 * local placeholder. The bundled gateway starts with `api key: off` and accepts
 * any bearer; the value never leaves the loopback interface.
 *
 * This was the second real-world failure: the adapter could list models and
 * resolve them, yet every chat turn finished with a `PI_AI_ERROR` finish chunk.
 */
const LOCAL_API_KEY = 'dsh-workbuddy-hub-local'

/**
 * Inert pi-ai auth plane.
 *
 * This route authenticates only through the loopback gateway (which itself
 * needs no bearer token unless the user configured one), so pi-ai's credential
 * store and ambient discovery must answer "nothing stored, nothing set" — the
 * fixed local key above is supplied by the adapter, not by pi-ai's store.
 */
const INERT_AUTH = Object.freeze({
  credentials: {
    async read() { return undefined },
    async list() { return [] },
    async modify() {
      throw new Error('dsh-workbuddy-hub: the workbuddy-hub route has no pi-ai credential lifecycle')
    },
    async delete() {},
  },
  authContext: {
    async env() { return undefined },
    async fileExists() { return false },
  },
})

/**
 * One resolved pi-ai provider profile for the route.
 *
 * @param {object} piProvider
 * @param {string} providerId
 * @param {string} displayName
 * @returns {object}
 */
function buildProfile(piProvider, providerId, displayName) {
  return {
    provider: providerId,
    displayName,
    streamIdleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
    retryPolicy: resolveRetryPolicy(undefined, 'dsh-workbuddy-hub'),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...IMAGE_BUDGETS,
    piProvider,
  }
}

/**
 * Create the provider/adapter pair for the gateway route.
 *
 * @param {{
 *   providerId: string,
 *   displayName: string,
 *   baseURL: string,
 *   models: object[],
 *   resolveAttachments?: () => object | undefined,
 *   resolveImageAccess?: (attachments: object, ref: object) => object | undefined,
 * }} options
 * @returns {{ adapter: PiAiAdapter, setModels(models: object[]): void, modelCount(): number }}
 */
export function createHubAdapter(options) {
  const providerId = typeof options?.providerId === 'string' ? options.providerId : ''
  const displayName = typeof options?.displayName === 'string' ? options.displayName : providerId
  const baseURL = typeof options?.baseURL === 'string' ? options.baseURL : ''

  /** @param {unknown} value */
  const normalizeModels = (value) => (Array.isArray(value) ? [...value] : [])

  /** @type {object[]} */
  let currentModels = normalizeModels(options?.models)

  /**
   * Build the pi-ai provider for one catalog snapshot.
   *
   * @param {object[]} models
   * @returns {object}
   */
  function buildProvider(models) {
    return createLocalProvider({
      id: providerId,
      name: displayName,
      baseUrl: baseURL,
      auth: {
        apiKey: {
          name: displayName,
          resolve: async () => ({ auth: { apiKey: LOCAL_API_KEY }, source: displayName }),
        },
      },
      models,
      api: openAICompletionsApi(),
    })
  }

  /**
   * Snapshot of provider + profiles for one catalog.
   *
   * @param {object[]} models
   * @returns {{ piProvider: object, profiles: Map<string, object> }}
   */
  function buildSnapshot(models) {
    const piProvider = buildProvider(models)
    return {
      piProvider,
      profiles: new Map([[providerId, buildProfile(piProvider, providerId, displayName)]]),
    }
  }

  let snapshot = buildSnapshot(currentModels)

  const adapter = new PiAiAdapter({
    profiles: () => snapshot.profiles,
    // pi-ai refuses to dispatch without a non-empty key; the gateway has auth
    // off, so a fixed loopback placeholder is the whole credential story here.
    resolveApiKey: async () => LOCAL_API_KEY,
    auth: INERT_AUTH,
    // Image turns arrive as durable attachment references. Both hooks are read
    // lazily from the host's attachment/fs services by lib/index.js, so a
    // service mounted after this plugin's apply is still picked up per request.
    resolveAttachments: options.resolveAttachments,
    resolveImageAccess: options.resolveImageAccess,
  })

  /**
   * Publish a refreshed catalog. Replacing the provider AND the profiles map is
   * what makes `PiAiAdapter` rebuild its internal snapshot on the next read.
   *
   * @param {object[]} models
   */
  function setModels(models) {
    currentModels = normalizeModels(models)
    snapshot = buildSnapshot(currentModels)
  }

  return {
    adapter,
    setModels,
    modelCount: () => currentModels.length,
  }
}
