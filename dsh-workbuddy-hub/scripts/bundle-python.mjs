/**
 * Copy the Python gateway this plugin ships into `python/`.
 *
 * The plugin's host half starts `python/wb_proxy.py`; the source of truth stays
 * the sibling `workbuddy2api-hub` checkout (or `WB2API_SOURCE`). Only runtime
 * modules are copied — never `accounts/`, `usage/`, tests, or the dashboard —
 * so a plugin tarball cannot carry somebody's credentials or usage history.
 *
 * Run: node scripts/bundle-python.mjs
 * Verify only: node scripts/bundle-python.mjs --check
 */
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = resolve(
  process.env.WB2API_SOURCE ?? join(pluginRoot, '..', 'workbuddy2api-hub'),
)
const destRoot = join(pluginRoot, 'python')

/** Every module `wb_proxy.py` imports at load time, directly or transitively. */
const MODULES = [
  'wb_accounts.py',
  'wb_activity.py',
  'wb_agents.py',
  'wb_atrest.py',
  'wb_catalog.py',
  'wb_fingerprint.py',
  'wb_identity.py',
  'wb_ipintel.py',
  'wb_modelsdev.py',
  'wb_pricing.py',
  'wb_probes.py',
  'wb_prompt.py',
  'wb_scheduler.py',
  'wb_settings.py',
  'wb_tasks.py',
  'wb_updates.py',
  'wb_upstream_pool.py',
  'wb_webagent.py',
  'wb_webtools.py',
  'wb_proxy.py',
]

/** Non-Python files the modules read from their own directory. */
const DATA_FILES = ['pricing/pricing.json']

const checkOnly = process.argv.includes('--check')

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function projectVersion() {
  try {
    const text = await readFile(join(sourceRoot, 'pyproject.toml'), 'utf8')
    return /^\s*version\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

async function findPython() {
  const candidates = [
    { cmd: process.env.WORKBUDDY_HUB_PYTHON, args: [] },
    { cmd: 'python3', args: [] },
    { cmd: 'python', args: [] },
    { cmd: 'py', args: ['-3'] },
  ].filter((candidate) => candidate.cmd)
  for (const candidate of candidates) {
    try {
      await run(candidate.cmd, [...candidate.args, '-c', 'import sys; print(sys.version)'], {
        timeout: 10_000,
        windowsHide: true,
      })
      return candidate
    } catch {
      // Try the next candidate.
    }
  }
  return undefined
}

if (!existsSync(sourceRoot)) {
  console.error(`bundle-python: source tree not found: ${sourceRoot}`)
  process.exit(1)
}

const pyproject = await projectVersion()
const files = []

for (const name of [...MODULES, ...DATA_FILES]) {
  const from = join(sourceRoot, name)
  const to = join(destRoot, name)
  if (!existsSync(from)) {
    console.error(`bundle-python: missing required module: ${name}`)
    process.exit(1)
  }
  if (!checkOnly) {
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to)
  }
  files.push({ name, sha256: await sha256(from), bytes: (await stat(from)).size })
}

const manifest = {
  schemaVersion: 1,
  generator: 'scripts/bundle-python.mjs',
  source: 'workbuddy2api-hub',
  projectVersion: pyproject,
  bundledAt: new Date().toISOString(),
  files,
}

if (checkOnly) {
  console.log(`bundle-python: ${files.length} files present (${pyproject}), check only`)
} else {
  await writeFile(join(destRoot, 'BUNDLED.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(`bundle-python: bundled ${files.length} files from ${sourceRoot} (v${pyproject})`)
}

// Import check: `--help` exits through argparse after every module import, so a
// broken copy fails here rather than on a user's first plugin load.
const python = await findPython()
if (python === undefined) {
  console.warn('bundle-python: no Python 3 found; skipped import check')
  process.exit(0)
}
try {
  const { stdout } = await run(
    python.cmd,
    [...python.args, join(destRoot, 'wb_proxy.py'), '--help'],
    { timeout: 30_000, windowsHide: true, cwd: destRoot },
  )
  if (!stdout.includes('OpenAI-compatible')) {
    throw new Error('unexpected --help output')
  }
  console.log(`bundle-python: import check passed (${python.cmd} ${python.args.join(' ').trim()})`)
} catch (error) {
  console.error('bundle-python: import check failed')
  console.error(error?.stderr ?? error?.message ?? error)
  process.exit(1)
}

// The import check writes bytecode next to the modules; never ship it.
await rm(join(destRoot, '__pycache__'), { recursive: true, force: true })

// Snapshot any files that are present but unreferenced by the manifest.
const bundled = (await readdir(destRoot, { recursive: true }))
  .map((entry) => String(entry).replaceAll('\\', '/'))
  .filter((entry) => entry.endsWith('.py') && !MODULES.includes(entry))
if (bundled.length > 0) {
  console.warn(`bundle-python: unexpected .py files in python/: ${bundled.join(', ')}`)
}
