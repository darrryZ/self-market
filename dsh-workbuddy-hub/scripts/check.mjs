/**
 * Static self-check for the plugin package. Run before install/verify:
 *
 *   node scripts/check.mjs
 *
 * It cannot prove the plugin works (see docs/VERIFY.md for that); it proves the
 * package is well-formed and that no bundled file silently drifted from its
 * manifest.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

const fail = (message) => failures.push(message)
const note = (message) => notes.push(message)

async function text(rel) {
  return readFile(join(root, rel), 'utf8')
}

const pkg = JSON.parse(await text('package.json'))
if (pkg.name !== 'dsh-workbuddy-hub') fail(`package.json name is ${pkg.name}`)
if (pkg.type !== 'module') fail('package.json must be type=module')
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('package.json dsh.bundle.patch is missing')
if (!Array.isArray(pkg.dsh?.client?.inject)) fail('package.json dsh.client.inject is missing')
if (pkg.dsh?.client?.platform !== 'web') fail('package.json dsh.client.platform must be web')

for (const file of [
  'lib/index.js',
  'lib/contract.js',
  'lib/gateway.js',
  'lib/scan.js',
  'lib/models.js',
  'lib/adapter.js',
  'lib/routes.js',
  'lib/fallback-models.js',
  'client/client.js',
  'cordis.patch.yml',
  'LICENSE',
  'python/wb_proxy.py',
]) {
  if (!existsSync(join(root, file))) fail(`missing required file: ${file}`)
}

// Every lib module must at least parse as ESM.
for (const file of (await readdir(join(root, 'lib'))).filter((name) => name.endsWith('.js'))) {
  const result = spawnSync(process.execPath, ['--check', join(root, 'lib', file)], {
    encoding: 'utf8',
  })
  if (result.status !== 0) fail(`lib/${file} does not parse: ${result.stderr.trim()}`)
}

const client = await text('client/client.js')
if (!client.includes('window.__ModuleLoader__.load')) fail('client/client.js is not a __ModuleLoader__ bundle')
if (!client.includes("'dsh-workbuddy-hub'")) fail('client/client.js does not name its module id')
if (!client.includes('/dsh-workbuddy-hub/api')) fail('client/client.js does not use the API prefix')
if (/\brequire\(['"](fs|path|node:)/.test(client)) fail('client bundle must not require node builtins')

const contract = await text('lib/contract.js')
for (const constant of ['API_PREFIX', 'PROVIDER_ID', 'PROVIDER_DISPLAY_NAME', 'ENDPOINTS']) {
  if (!contract.includes(constant)) fail(`lib/contract.js is missing ${constant}`)
}

// The bundled gateway must match the manifest written by bundle-python.mjs.
const manifestPath = join(root, 'python', 'BUNDLED.json')
if (!existsSync(manifestPath)) {
  fail('python/BUNDLED.json is missing — run node scripts/bundle-python.mjs')
} else {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  for (const entry of manifest.files ?? []) {
    const file = join(root, 'python', entry.name)
    if (!existsSync(file)) {
      fail(`manifest lists missing file: python/${entry.name}`)
      continue
    }
    const digest = createHash('sha256').update(await readFile(file)).digest('hex')
    if (digest !== entry.sha256) fail(`python/${entry.name} drifted from BUNDLED.json — re-run bundle-python.mjs`)
  }
  note(`bundled gateway v${manifest.projectVersion}, ${manifest.files?.length ?? 0} files`)
}

// A plugin tarball must never carry runtime data from the gateway checkout.
for (const forbidden of ['accounts', 'usage']) {
  if (existsSync(join(root, 'python', forbidden))) fail(`python/${forbidden}/ must never be bundled`)
}

// Fallback catalog sanity.
const fallback = await text('lib/fallback-models.js')
const modelCount = (fallback.match(/"id":/g) ?? []).length
if (modelCount === 0) fail('lib/fallback-models.js has no models')
else note(`fallback catalog: ${modelCount} models`)

if (failures.length > 0) {
  console.error('check: FAILED')
  for (const message of failures) console.error(`  - ${message}`)
  process.exit(1)
}
console.log('check: OK')
for (const message of notes) console.log(`  · ${message}`)
