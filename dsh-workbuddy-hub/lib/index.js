/**
 * dsh-workbuddy-hub 鈥?host half.
 *
 * Packages the local `workbuddy2api-hub` Python gateway as a DeepSeek Harness
 * bundle plugin. On load it:
 *
 *   1. starts the bundled gateway on loopback (`python/wb_proxy.py`) with an
 *      isolated data directory under `$DSH_HOME/workbuddy-hub/`,
 *   2. registers the `workbuddy-hub` provider route with the DSH LLM seam,
 *      serving the models the gateway advertises on `/v1/models`,
 *   3. serves the settings card's HTTP routes (`/dsh-workbuddy-hub/api/*`),
 *      whose only account-onboarding path is scanning the locally signed-in
 *      WorkBuddy desktop client.
 *
 * Deliberately NOT implemented (avoid duplicating the reference plugin's
 * feature set): OAuth/browser sign-in, `.info` file import, custom upstreams,
 * account pools, check-in, credits, dashboards, schedulers.
 *
 * @module dsh-workbuddy-hub
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { createGatewayManager } from './gateway.js'
import { createScanService } from './scan.js'
import { createRealmSync } from './realm.js'
import { probeModelAvailability } from './probe.js'
import { readModelCache, writeModelCache } from './model-cache.js'
import { toPiModels, summarizeModels } from './models.js'
import { createHubAdapter } from './adapter.js'
import { registerRoutes } from './routes.js'
import { FALLBACK_MODELS } from './fallback-models.js'
import { DEFAULT_PORT, PLUGIN_NAME, PROVIDER_DISPLAY_NAME, PROVIDER_ID } from './contract.js'

/** Cordis plugin name. The bundle patch inserts the entry under id `workbuddy-hub`. */
export const name = PLUGIN_NAME

/**
 * The LLM seam is the one hard dependency: without it there is no provider to
 * register. `webServer` is optional (a headless profile has no browser UI) and
 * is injected separately.
 */
export const inject = ['llm']

/**
 * Plugin configuration.
 *
 * The same defaults apply when a profile sets no config at all. The Models
 * settings page needs a registered schema for this namespace to render the
 * provider's row at all (an undeclared live route is picker-only), while the
 * card itself lives in the settings nav — so the fields here are the ones a
 * user may want to change without editing YAML.
 */
export const Config = z.object({
  // `.volatile()` is what makes the host expose this namespace in
  // `settings.describe()` (live fields only); without it the entry has no
  // settings address and the Models page cannot render a provider row.
  port: z.number().min(1).max(65535).default(DEFAULT_PORT).volatile()
    .description('本地网关端口（重启 DSH 后生效）。也可用 WORKBUDDY_HUB_PORT。'),
  pythonPath: z.string().default('').volatile()
    .description('Python 3.9+ 解释器路径；留空自动探测 python3 / python / py -3。'),
  autoStart: z.boolean().default(true).volatile()
    .description('DSH 启动时自动拉起网关。'),
  dataDir: z.string().default('').volatile()
    .description('网关数据目录；留空使用 $DSH_HOME/workbuddy-hub。'),
  verifyModels: z.boolean().default(true).volatile()
    .description('启动与刷新时对本机网关的模型做一次连通性验证，只暴露可用的模型。'),
})

/** Read a possibly-volatile config field as its plain value. */
function unwrap(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/** Directory holding this package (鈥?dsh-workbuddy-hub/). */
const packageRoot = fileURLToPath(new URL('..', import.meta.url))

/** Absolute path of the bundled gateway sources. */
const pythonDir = join(packageRoot, 'python')

/**
 * This package's version, shown on the settings card so a freshly installed
 * copy can be told apart from a still-loaded older one without restarting.
 */
const PACKAGE_VERSION = (() => {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed.version === 'string' ? parsed.version : 'unknown'
  } catch {
    return 'unknown'
  }
})()

/** `$DSH_HOME` with the same fallback the host uses. */
function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv : join(homedir(), '.dsh')
}

/** Resolve the loopback port from environment, then config, then the default. */
function resolvePort(config) {
  const candidates = [process.env.WORKBUDDY_HUB_PORT, unwrap(config?.port), DEFAULT_PORT]
  for (const candidate of candidates) {
    const value = Number(candidate)
    if (Number.isInteger(value) && value > 0 && value < 65536) return value
  }
  return DEFAULT_PORT
}

/**
 * Apply the plugin.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ port?: number, pythonPath?: string, autoStart?: boolean, dataDir?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const port = resolvePort(config)
  const baseURL = `http://127.0.0.1:${port}`
  // pi-ai's openai-completions API appends `/chat/completions` to the model's
  // baseUrl, so the provider route points at the gateway's OpenAI-compatible
  // `/v1` root (the gateway also accepts the bare form, but `/v1` is what every
  // other OpenAI client is configured with).
  const providerBaseURL = `${baseURL}/v1`
  const configDataDir = unwrap(config.dataDir)
  const configPythonPath = unwrap(config.pythonPath)
  const dataDir =
    (typeof configDataDir === 'string' && configDataDir.trim() !== ''
      ? configDataDir.trim()
      : undefined)
    ?? (typeof process.env.WORKBUDDY_HUB_DATA_DIR === 'string' && process.env.WORKBUDDY_HUB_DATA_DIR.trim() !== ''
      ? process.env.WORKBUDDY_HUB_DATA_DIR.trim()
      : undefined)
    ?? join(dshHome(), 'workbuddy-hub')

  const gateway = createGatewayManager({
    port,
    pythonPath:
      (typeof configPythonPath === 'string' && configPythonPath.trim() !== ''
        ? configPythonPath.trim()
        : undefined) ?? process.env.WORKBUDDY_HUB_PYTHON,
    dataDir,
    pythonDir,
    logger: ctx.logger,
  })
  const scan = createScanService({ gateway })
  const syncRealm = createRealmSync({ scan, logger: ctx.logger })
  const verifyModels = unwrap(config.verifyModels) !== false

  /**
   * Latest validation outcome, surfaced by the settings card. `undefined`
   * until the first pass finishes; `probing` covers the in-flight window.
   */
  let probing = false
  /** @type {{ realm: string, at: number, rejected: {id:string,reason:string}[], unknown: {id:string,reason?:string}[] } | undefined} */
  let lastProbe

  // The provider is registered synchronously with the static fallback catalog,
  // so models are selectable even before the gateway answers (or if it cannot
  // start). The first successful `/v1/models` read replaces the catalog.
  let models = toPiModels(FALLBACK_MODELS, { baseURL: providerBaseURL, providerId: PROVIDER_ID })
  const hub = createHubAdapter({
    providerId: PROVIDER_ID,
    displayName: PROVIDER_DISPLAY_NAME,
    baseURL: providerBaseURL,
    models,
    // DSH carries image turns as durable attachment references, not inline
    // bytes. Without this bridge the pi-ai adapter refuses every image request
    // locally (`UNSUPPORTED_CONTENT`) before the gateway is ever called.
    // Resolve the services through ctx.get on each call: attachments and fs
    // may mount after this plugin's synchronous apply.
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments,
      hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
      ref,
    ),
  })

  const releaseAdapter = ctx.llm.registerAdapter([PROVIDER_ID], hub.adapter)
  ctx.effect(() => () => {
    try {
      releaseAdapter()
    } catch {
      // The registry was already disposed with the fiber.
    }
  })

  /**
   * Signature of the catalog last published to the host. The picker renders
   * whatever the host last announced; it only re-lists adapter models after a
   * topology event (`llm/adapters-updated`). Updating `setModels` alone leaves
   * an open conversation picker showing the old set until a reconnect — the
   * "card updated, chat picker stale" report.
   *
   * `AdapterRegistrationHandle.replace` is the public way to publish the same
   * route set again, and the host emits that event in its commit section.
   */
  let publishedSignature = JSON.stringify(summarizeModels(models))
  /** Successful topology announcements, surfaced for diagnostics. */
  let catalogNotifications = 0

  function notifyTopologyChanged() {
    try {
      releaseAdapter.replace([PROVIDER_ID])
      catalogNotifications += 1
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      if (code !== 'REGISTRATION_DISPOSED') {
        ctx.logger.warn('dsh-workbuddy-hub: model catalog refresh notification failed', error)
      }
    }
  }

  // The loader entry id doubles as this plugin's settings namespace. It must be
  // the id the host serves: `settings.describe()` resolves entries by EXACT id.
  const settingsNs = ctx.fiber?.entry?.options?.id ?? PLUGIN_NAME

  // Declare the route in the configurable-provider directory. Without this the
  // route is "undeclared": it appears in the model picker but has no settings
  // address, so the Settings → Models page renders no row for it (the host
  // documents this explicitly). With the declaration the page shows a
  // "WorkBuddy Hub" row; its editor is the plugin's own settings card.
  let releaseDirectory
  try {
    releaseDirectory = ctx.llm.registerConfigurableProviders([{
      provider: PROVIDER_ID,
      displayName: PROVIDER_DISPLAY_NAME,
      settingsNs,
      settingsPath: [],
      declared: false,
      defaultBaseURL: providerBaseURL,
      nativeAuth: { env: [], oauth: false },
    }])
  } catch (error) {
    ctx.logger.warn('dsh-workbuddy-hub: provider directory declaration failed', error)
  }
  ctx.effect(() => () => {
    try {
      releaseDirectory?.()
    } catch {
      // Already withdrawn with the fiber.
    }
  })

  // This plugin owns its own page (the settings card); suppress the generic
  // auto-generated form for the same namespace.
  ctx.inject(['settings'], (sctx) => {
    try {
      const settings = sctx.settings
      sctx.effect(() => settings.configure({ auto: false }, ctx.fiber))
    } catch (error) {
      ctx.logger.warn('dsh-workbuddy-hub: settings presentation policy failed', error)
    }
  })

  /** Publish one catalog snapshot to the adapter. */
  function applyModels(entries) {
    const next = toPiModels(entries, { baseURL: providerBaseURL, providerId: PROVIDER_ID })
    if (next.length > 0) {
      const signature = JSON.stringify(summarizeModels(next))
      const changed = signature !== publishedSignature
      models = next
      hub.setModels(next)
      publishedSignature = signature
      // Force the host's topology event so open conversation pickers re-list
      // the provider instead of keeping the previous catalog until reconnect.
      if (changed) notifyTopologyChanged()
    }
    return models.length
  }

  /** The gateway's current upstream exit, tolerating a transient failure. */
  async function currentRealm() {
    try {
      return (await gateway.health())?.realm ?? ''
    } catch {
      return ''
    }
  }

  /**
   * Validate every advertised model against the live gateway and publish only
   * the ones that answered. A pass that would empty the picker keeps the
   * current list instead — an account-level outage must not look like "the
   * plugin has no models".
   */
  async function validateCatalog(entries, realm) {
    probing = true
    try {
      const result = await probeModelAvailability({ gateway, entries })
      const at = Date.now()
      lastProbe = { realm, at, rejected: result.rejected, unknown: result.unknown }
      if (result.available.length === 0) {
        ctx.logger.warn(
          'dsh-workbuddy-hub: every advertised model failed validation; '
          + 'keeping the previous catalog instead of emptying the model picker',
        )
        applyModels(entries)
        return { modelCount: models.length, rejected: result.rejected, unknown: result.unknown }
      }
      applyModels(result.available)
      void writeModelCache(dataDir, {
        realm,
        availableIds: result.available.map((entry) => entry.id),
        rejected: result.rejected,
      }).catch((error) => {
        ctx.logger.warn('dsh-workbuddy-hub: model cache write failed', error)
      })
      if (result.rejected.length > 0) {
        ctx.logger.info(
          `dsh-workbuddy-hub: validated ${result.available.length}/${entries.length} model(s) on realm "${realm}"; `
          + `filtered ${result.rejected.length} unavailable`,
        )
      }
      return { modelCount: models.length, rejected: result.rejected, unknown: result.unknown }
    } finally {
      probing = false
    }
  }

  /**
   * Refetch the gateway catalog, immediately publish the previous run's
   * validated set for this realm (if any), then revalidate against the live
   * gateway and publish the final set.
   */
  async function refreshModels() {
    const entries = await scan.models()
    if (entries.length === 0) throw new Error('gateway answered /v1/models with an empty catalog')
    const realm = await currentRealm()
    const cached = await readModelCache(dataDir)
    if (cached !== undefined && cached.realm === realm) {
      const keep = new Set(cached.availableIds)
      const filtered = entries.filter((entry) => keep.has(entry.id))
      if (filtered.length > 0) applyModels(filtered)
    }
    if (!verifyModels) {
      lastProbe = undefined
      applyModels(entries)
      return { modelCount: models.length, rejected: [], unknown: [] }
    }
    return validateCatalog(entries, realm)
  }

  /** Facts the settings card renders. Never contains credentials. */
  function providerState() {
    let directoryDeclared = false
    try {
      directoryDeclared = (ctx.llm.listConfigurableProviders?.() ?? [])
        .some((entry) => entry.provider === PROVIDER_ID)
    } catch {
      // Older host without the directory API.
    }
    // A settings namespace must exist for the Models page to render a row at
    // all (`configured` requires a resolved namespace). The host builds it from
    // this module's exported `Config`.
    let settingsNamespace = false
    let settingsPresent = false
    let settingsNamespaces = []
    let settingsError = null
    try {
      const getService = typeof ctx.get === 'function' ? ctx.get.bind(ctx) : undefined
      const settings = getService === undefined ? undefined : getService('settings')
      settingsPresent = settings !== null && typeof settings === 'object'
      const descriptors = settings?.describe?.() ?? []
      settingsNamespaces = descriptors.map((descriptor) => descriptor.ns)
      settingsNamespace = descriptors.some((descriptor) => descriptor.ns === settingsNs)
    } catch (error) {
      settingsError = error instanceof Error ? error.message : String(error)
    }
    return {
      id: PROVIDER_ID,
      displayName: PROVIDER_DISPLAY_NAME,
      baseURL: providerBaseURL,
      modelCount: hub.modelCount(),
      models: summarizeModels(models),
      settingsNs,
      directoryDeclared,
      settingsNamespace,
      settingsPresent,
      settingsNamespaces,
      settingsError,
      verifyModels,
      probing,
      probeRealm: lastProbe?.realm ?? null,
      probeUpdatedAt: lastProbe?.at ?? null,
      rejectedModels: lastProbe?.rejected ?? [],
      unknownModels: lastProbe?.unknown ?? [],
      catalogNotifications,
    }
  }

  // Route handlers share this small runtime object; `registerRoutes` owns the
  // HTTP details and error envelope.
  const runtime = {
    gateway,
    scan,
    adapterHandle: hub,
    refreshModels,
    syncRealm,
    getProviderState: providerState,
    pluginVersion: PACKAGE_VERSION,
    logger: ctx.logger,
  }

  ctx.inject(['webServer'], (webCtx) => {
    let dispose
    try {
      dispose = registerRoutes(webCtx, runtime)
    } catch (error) {
      ctx.logger.error('dsh-workbuddy-hub: settings routes failed to register', error)
      return
    }
    webCtx.effect(() => () => {
      try {
        dispose?.()
      } catch {
        // Already unregistered with the web server.
      }
    })
  })

  let stopping = false
  ctx.effect(() => () => {
    stopping = true
    return gateway.stop()
  })

  if (unwrap(config?.autoStart) === false) {
    ctx.logger.info('dsh-workbuddy-hub: autoStart is disabled; the gateway is not started')
    return
  }

  void (async () => {
    try {
      const snapshot = await gateway.ensure()
      if (stopping) return
      const realm = await syncRealm()
      if (stopping) return
      const entries = await scan.models()
      if (stopping) return

      // Publish the previous run's validated set for this realm immediately, so
      // the picker never waits on the connectivity pass. Fall back to the full
      // advertised catalog when there is no cache (or it belongs to another
      // realm, which is exactly the stale-set case the cache key prevents).
      const realmName = realm.to ?? (await currentRealm())
      const cached = await readModelCache(dataDir)
      let initial = entries
      if (cached !== undefined && cached.realm === realmName) {
        const keep = new Set(cached.availableIds)
        const filtered = entries.filter((entry) => keep.has(entry.id))
        if (filtered.length > 0) initial = filtered
      }
      const initialCount = applyModels(initial)
      ctx.logger.info(
        `dsh-workbuddy-hub: gateway ${snapshot.attached ? 'attached' : 'started'} on ${baseURL} `
        + `with ${initialCount} model(s) on realm "${realmName || 'unknown'}"; `
        + `provider "${PROVIDER_ID}" is ready`,
      )

      if (!verifyModels) return
      // Background validation: startup stays fast, and the card shows the
      // probing state until the final set lands.
      void validateCatalog(entries, realmName)
        .then((result) => {
          if (stopping) return
          ctx.logger.info(
            `dsh-workbuddy-hub: model validation done on realm "${realmName}": `
            + `${result.modelCount} available, ${result.rejected.length} filtered`,
          )
        })
        .catch((error) => {
          ctx.logger.warn('dsh-workbuddy-hub: model validation failed', error)
        })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger.warn(
        `dsh-workbuddy-hub: gateway is not ready yet (${message}); `
        + `the ${PROVIDER_ID} provider keeps its fallback catalog and the settings card can start it`,
      )
    }
  })()
}
