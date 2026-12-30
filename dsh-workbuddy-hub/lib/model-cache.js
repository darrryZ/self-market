/**
 * Persistent "last known good" model catalog.
 *
 * Valve: restarting DSH kicks off a fresh connectivity validation, but that
 * takes a few seconds and costs one tiny request per model. Until it finishes
 * the provider should keep advertising the previous run's validated set —
 * never a stale realm's set, and never a set that includes models proven
 * unavailable.
 *
 * The file lives beside the gateway data (`$DSH_HOME/workbuddy-hub/`) and holds
 * only model ids, a realm name, and refusal text. No credentials.
 *
 * @module dsh-workbuddy-hub/model-cache
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** File name inside the plugin's gateway data dir. */
const CACHE_FILE = 'available-models.json'

/**
 * @param {string} dataDir
 * @returns {string}
 */
export function modelCachePath(dataDir) {
  return join(dataDir, CACHE_FILE)
}

/**
 * Read the last validated catalog. Any malformed file is treated as absent.
 *
 * @param {string} dataDir
 * @returns {Promise<{ realm: string, availableIds: string[], rejected: { id: string, reason: string }[], updatedAt: number } | undefined>}
 */
export async function readModelCache(dataDir) {
  try {
    const raw = await readFile(modelCachePath(dataDir), 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return undefined
    const realm = typeof parsed.realm === 'string' ? parsed.realm : ''
    const availableIds = Array.isArray(parsed.availableIds)
      ? parsed.availableIds.filter((value) => typeof value === 'string')
      : []
    const rejected = Array.isArray(parsed.rejected)
      ? parsed.rejected
        .filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string')
        .map((row) => ({ id: row.id, reason: typeof row.reason === 'string' ? row.reason : '' }))
      : []
    if (realm === '' || availableIds.length === 0) return undefined
    return {
      realm,
      availableIds,
      rejected,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    }
  } catch {
    return undefined
  }
}

/**
 * Persist the validated catalog atomically (temp file + rename).
 *
 * @param {string} dataDir
 * @param {{ realm: string, availableIds: string[], rejected: { id: string, reason: string }[] }} value
 * @returns {Promise<void>}
 */
export async function writeModelCache(dataDir, { realm, availableIds, rejected }) {
  const path = modelCachePath(dataDir)
  await mkdir(dirname(path), { recursive: true })
  const payload = JSON.stringify({
    schemaVersion: 1,
    realm,
    availableIds,
    rejected: Array.isArray(rejected) ? rejected.slice(0, 200) : [],
    updatedAt: Date.now(),
  }, null, 2)
  const temp = `${path}.tmp`
  await writeFile(temp, payload, 'utf8')
  await rename(temp, path)
}
