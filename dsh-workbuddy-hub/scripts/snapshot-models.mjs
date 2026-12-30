/**
 * Refresh `lib/fallback-models.js` from a running gateway.
 *
 * Usage: node scripts/snapshot-models.mjs [http://127.0.0.1:8799]
 *
 * The fallback catalog keeps the DSH model picker populated before the bundled
 * gateway has answered its first request. Only metadata is written — ids,
 * display names, sizes, modalities, and reasoning tiers — so the snapshot
 * never contains account data.
 */
import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const base = (process.argv[2] ?? process.env.WORKBUDDY_HUB_BASE ?? 'http://127.0.0.1:8799').replace(/\/$/, '')
const response = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(20_000) })
if (!response.ok) {
  console.error(`snapshot-models: ${base}/v1/models answered HTTP ${response.status}`)
  process.exit(1)
}
const payload = await response.json()
const entries = (payload.data ?? []).map((entry) => ({
  id: entry.id,
  name: entry.name ?? entry.id,
  context_length: entry.context_length ?? 1_000_000,
  max_output_tokens: entry.max_output_tokens,
  input_modalities: entry.input_modalities ?? ['text'],
  reasoning_efforts: entry.reasoning_efforts ?? [],
}))

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const body = `/**
 * Static model catalog used before the bundled gateway has answered its first
 * \`/v1/models\` request (and whenever it cannot start). Generated from the
 * gateway on ${new Date().toISOString().slice(0, 10)}; regenerate with
 * \`node scripts/snapshot-models.mjs\`.
 *
 * Only metadata is kept: ids, display names, context/output sizes, modalities,
 * and reasoning tiers. No credential or account data is included.
 *
 * @module dsh-workbuddy-hub/fallback-models
 */

/** @type {ReadonlyArray<object>} */
export const FALLBACK_MODELS = ${JSON.stringify(entries, null, 2)}
`
await writeFile(resolve(pluginRoot, 'lib/fallback-models.js'), body, 'utf8')
console.log(`snapshot-models: wrote ${entries.length} models from ${base}`)
