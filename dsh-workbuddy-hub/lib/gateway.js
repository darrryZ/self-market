/**
 * Gateway process manager for the bundled `python/wb_proxy.py`.
 *
 * Responsibilities (see `docs/PLUGIN-SPEC.md` §4.1):
 *
 * - detect and attach to a gateway that is already listening on the port;
 * - otherwise spawn the bundled Python gateway against an isolated data dir,
 *   wait for `/health`, and own its lifetime;
 * - run the panel login dance (`POST /panel/login` + `X-Panel-Token`) so the
 *   account endpoints can be reached without ever storing the token on disk;
 * - stop the child reliably (Windows: `taskkill /T /F`) and keep a small,
 *   redacted ring buffer of its output for the settings card.
 *
 * Nothing in here may log or throw a panel password, panel token, API token or
 * full account uid: the snapshot's `log` travels to the browser.
 *
 * @module dsh-workbuddy-hub/gateway
 */

import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Interpreter probe that also rejects a Python older than the gateway needs. */
const PYTHON_VERSION_CHECK = 'import sys; print(sys.version_info >= (3, 9))'

/** How long `start()` waits for `/health` after spawning. */
const START_TIMEOUT_MS = 25_000

/** Poll interval while waiting for `/health`. */
const HEALTH_POLL_INTERVAL_MS = 300

/** Attach probe timeout: a healthy gateway answers in milliseconds. */
const ATTACH_PROBE_TIMEOUT_MS = 1_500

/** A single `/health` read inside `health()` / the startup poll. */
const HEALTH_REQUEST_TIMEOUT_MS = 1_500

/** How long `stop()` waits for the child to disappear before forcing it. */
const STOP_GRACE_MS = 5_000

/** Captured log lines kept in memory; the snapshot exposes the last 120. */
const LOG_BUFFER_SIZE = 200

/** Log lines exposed to the browser / carried in a startup error. */
const LOG_TAIL_SIZE = 120
const STARTUP_ERROR_TAIL_SIZE = 20

/** Character budget for an error message that embeds gateway output. */
const ERROR_TAIL_MAX_CHARS = 2_500

/**
 * During startup, forward only lines that look like real trouble to the host
 * logger. A normal gateway boot prints a dozen informational lines
 * (panel/accounts/realm/listening); none of those deserve a WARN in the DSH
 * log. The full output still goes to the in-memory ring buffer.
 */
const STARTUP_WARN_PATTERN = /error|traceback|exception|failed|refus|denied|EADDR|not found|cannot/i

/**
 * Normal boot lines that merely *look* alarming. The fresh-data-dir gateway
 * prints "catalog : app cache not found - will use the model API instead" on
 * every start; matching the generic "not found" rule above would turn a benign
 * informational line into a WARN on every plugin load.
 */
const STARTUP_BENIGN_PATTERN = /catalog\s*:\s*app cache not found/i

const IS_WINDOWS = process.platform === 'win32'

/**
 * Redact credential material from any text that may reach a log, an error
 * message or the browser.
 *
 * Deliberately conservative: a line that merely contains the WORD "password"
 * ("panel password required") survives, while anything shaped like a value
 * assignment, a bearer token, a JWT or a long opaque id is replaced.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function redactSecrets(value) {
  let text = typeof value === 'string' ? value : String(value ?? '')
  // JWTs first: the generic long-id rule below would otherwise leave fragments.
  text = text.replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, '***')
  text = text.replace(/\b[Bb]earer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer ***')
  // Query-string style secrets (?key=..., &token=...).
  text = text.replace(/([?&](?:key|api_key|token|password|passwd|pwd|recoverKey)=)[^&\s"']+/gi, '$1***')
  // `password=...`, `token: ...`, `X-Panel-Token: ...` style assignments.
  text = text.replace(
    /\b(password|passwd|pwd|token|secret|api[_-]?key|panel[_-]?token)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;)}\]"']+)/gi,
    '$1$2***',
  )
  // The gateway's startup banner prints the full account uid ("account : <uid> @").
  // That shape is shorter than the generic rule below, so mask it explicitly.
  text = text.replace(/(\baccount\s*:\s*)[^\s@]+(\s*@)/gi, '$1***$2')
  // Command-line password flags, in case a future gateway echoes its argv.
  text = text.replace(/(--?panel-password\s+)\S+/gi, '$1***')
  // Long opaque identifiers: access tokens, panel tokens, full account uids,
  // session ids. Kept deliberately long so model ids and short uids survive.
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***')
  return text
}

/**
 * Sanitise one gateway output line before it enters the ring buffer.
 *
 * In addition to {@link redactSecrets}, mask credential file names (they embed
 * the account uid) and the startup banner's credential line.
 *
 * @param {string} line
 * @returns {string}
 */
function sanitizeLogLine(line) {
  let text = redactSecrets(line)
  text = text.replace(/(\bcredential\s*:\s*)\S+/gi, '$1***')
  text = text.replace(/[^\s\\/]+\.(info|json)\b/gi, '***.$1')
  return text
}

/**
 * @param {number} ms
 */
function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * Promisified `execFile` that never prints or rethrows its argv in a message.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileOptions} options
 */
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      if (error) {
        reject(error)
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/**
 * Split a raw child-process chunk into complete lines.
 *
 * @param {(line: string) => void} onLine
 * @returns {(chunk: Buffer | string) => void}
 */
function lineReader(onLine) {
  let buffered = ''
  return (chunk) => {
    buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let index = buffered.search(/\r?\n/)
    while (index !== -1) {
      const line = buffered.slice(0, index)
      buffered = buffered.slice(index + (buffered[index] === '\r' ? 2 : 1))
      if (line !== '') onLine(line)
      index = buffered.search(/\r?\n/)
    }
    // Long single-line output must not grow without bound.
    if (buffered.length > 16_384) {
      onLine(buffered)
      buffered = ''
    }
  }
}

/** No-op logger used when `options.logger` is absent. */
const NOOP_LOGGER = Object.freeze({ info() {}, warn() {}, error() {} })

/**
 * Build the Python candidate list in the order required by the spec:
 * `WORKBUDDY_HUB_PYTHON` → `options.pythonPath` → `python3` → `python` → `py -3`.
 *
 * @param {{ pythonPath?: string }} options
 * @param {Record<string, string>} env
 * @returns {Array<{ command: string, args: string[] }>}
 */
function pythonCandidates(options, env) {
  const candidates = []
  const seen = new Set()
  const add = (command, args = []) => {
    if (typeof command !== 'string' || command.trim() === '') return
    const key = `${command.trim()}\u0000${args.join(' ')}`
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ command: command.trim(), args })
  }
  add(env.WORKBUDDY_HUB_PYTHON ?? process.env.WORKBUDDY_HUB_PYTHON)
  add(options.pythonPath)
  add('python3')
  add('python')
  add('py', ['-3'])
  return candidates
}

/**
 * Normalise one of the accepted loopback spellings.
 *
 * @param {string} address
 * @returns {string}
 */
function stripMappedPrefix(address) {
  const value = address.trim()
  if (value.startsWith('::ffff:') && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.slice(7))) {
    return value.slice(7)
  }
  return value
}

/** The loopback forms a gateway may see for a same-machine caller. */
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * @param {string} address
 * @returns {boolean}
 */
export function isLoopbackAddress(address) {
  return typeof address === 'string' && LOOPBACK_ADDRESSES.has(stripMappedPrefix(address))
}

/**
 * Create the gateway lifecycle manager.
 *
 * @param {{
 *   port: number,
 *   pythonPath?: string,
 *   dataDir: string,
 *   pythonDir: string,
 *   logger?: { info?: Function, warn?: Function, error?: Function, debug?: Function },
 *   env?: Record<string, string>,
 * }} options
 */
export function createGatewayManager(options) {
  const port = Number(options?.port)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('createGatewayManager: port must be an integer between 1 and 65535')
  }
  if (typeof options?.dataDir !== 'string' || options.dataDir === '') {
    throw new Error('createGatewayManager: dataDir is required')
  }
  if (typeof options?.pythonDir !== 'string' || options.pythonDir === '') {
    throw new Error('createGatewayManager: pythonDir is required')
  }

  const dataDir = options.dataDir
  const pythonDir = options.pythonDir
  const baseURL = `http://127.0.0.1:${port}`
  const logger = options.logger ?? NOOP_LOGGER
  const childEnv = { ...(options.env ?? {}) }
  const panelPasswordPath = join(dataDir, 'panel-password')
  const accountsDir = join(dataDir, 'accounts')
  const usageDir = join(dataDir, 'usage')

  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null
  /** @type {Promise<object> | null} */
  let startPromise = null
  /** @type {Promise<void> | null} */
  let stopPromise = null
  /** @type {string | null} */
  let cachedPassword = null
  /** @type {string | null} */
  let cachedPanelToken = null

  let running = false
  let attached = false
  let owned = false
  let python = null
  let pid = null
  let startedAt = null
  let lastError = null
  let stopping = false
  /** @type {(() => void) | null} */
  let exitHook = null

  /** Sanitised gateway output, oldest first. @type {string[]} */
  const logLines = []

  /** @param {string} line */
  function pushLog(line) {
    const clean = sanitizeLogLine(line)
    if (clean === '') return
    logLines.push(clean)
    if (logLines.length > LOG_BUFFER_SIZE) logLines.splice(0, logLines.length - LOG_BUFFER_SIZE)
  }

  /** @param {number} count */
  function logTail(count) {
    return logLines.slice(-count)
  }

  /** Remove the current child's process-exit safety net. */
  function stopExitHook() {
    if (exitHook !== null) {
      process.removeListener('exit', exitHook)
      exitHook = null
    }
  }

  /** Reset every piece of runtime state (not the ring buffer). */
  function resetRuntimeState() {
    running = false
    attached = false
    owned = false
    python = null
    pid = null
    startedAt = null
    cachedPanelToken = null
    child = null
    stopExitHook()
  }

  /**
   * Read the panel password, generating and persisting one on first use.
   *
   * The gateway receives it as `--panel-password`; the plugin's own copy is the
   * source of truth for logging in after a restart (the gateway stores only a
   * hash in its accounts dir).
   *
   * @returns {Promise<string>}
   */
  async function ensurePanelPassword() {
    if (cachedPassword !== null) return cachedPassword
    await mkdir(dataDir, { recursive: true })
    try {
      const existing = (await readFile(panelPasswordPath, 'utf8')).trim()
      if (existing !== '') {
        cachedPassword = existing
        return cachedPassword
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    // 18 random bytes -> exactly 24 URL-safe characters.
    const password = randomBytes(18).toString('base64url')
    await writeFile(panelPasswordPath, password, { mode: 0o600 })
    cachedPassword = password
    return password
  }

  /**
   * Probe `/health` without throwing.
   *
   * `reachable:false` means "no HTTP response at all" (usually nothing bound to
   * the port). Anything that answers - even with a 404 or a foreign JSON body -
   * is reported as reachable and must be treated as a port conflict.
   *
   * @param {number} timeoutMs
   */
  async function probeHealth(timeoutMs) {
    try {
      const response = await fetch(`${baseURL}/health`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await response.text()
      let json = null
      try {
        json = text === '' ? null : JSON.parse(text)
      } catch {
        json = null
      }
      return { reachable: true, status: response.status, json, text }
    } catch (error) {
      return { reachable: false, error }
    }
  }

  /** @param {object | null} json */
  function isGatewayHealth(json) {
    return json !== null && typeof json === 'object' && !Array.isArray(json)
      && typeof json.accounts === 'number'
  }

  /**
   * Pick the interpreter actually used to spawn the gateway.
   *
   * @returns {Promise<{ command: string, args: string[], label: string }>}
   */
  async function resolvePython() {
    const candidates = pythonCandidates(options, childEnv)
    for (const candidate of candidates) {
      try {
        const { stdout } = await run(
          candidate.command,
          [...candidate.args, '-c', PYTHON_VERSION_CHECK],
          { timeout: 8_000, env: { ...process.env, ...childEnv } },
        )
        if (stdout.trim() === 'True') {
          return { ...candidate, label: [candidate.command, ...candidate.args].join(' ') }
        }
      } catch {
        // Try the next candidate; the final error names the knob to set.
      }
    }
    throw new Error(
      'no usable Python 3.9+ interpreter found - set WORKBUDDY_HUB_PYTHON or the plugin\'s pythonPath',
    )
  }

  /**
   * Kill synchronously from the process `exit` event (best effort: no promises
   * run there).
   *
   * @param {import('node:child_process').ChildProcess} proc
   */
  function installExitHook(proc) {
    stopExitHook()
    exitHook = () => {
      if (proc.pid === undefined) return
      try {
        if (IS_WINDOWS) {
          execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true })
        } else {
          proc.kill('SIGKILL')
        }
      } catch {
        // The process may already be gone; nothing else can be done on exit.
      }
    }
    process.once('exit', exitHook)
  }

  /**
   * `taskkill /T /F` for one pid, ignoring "already gone".
   *
   * @param {number} targetPid
   */
  async function taskkillTree(targetPid) {
    try {
      await run('taskkill', ['/PID', String(targetPid), '/T', '/F'], { timeout: 10_000 })
    } catch {
      // taskkill exits 128 for an unknown pid; the caller still force-kills.
      logger.warn?.('workbuddy-hub: taskkill reported a failure while stopping the gateway')
    }
  }

  /**
   * Wait for a child to exit, without leaking the timer.
   *
   * @param {import('node:child_process').ChildProcess} proc
   * @param {number} timeoutMs
   * @returns {Promise<boolean>} true when the process is gone
   */
  function waitForExit(proc, timeoutMs) {
    if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true)
    return new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        proc.removeListener('exit', onExit)
        resolve(value)
      }
      const onExit = () => finish(true)
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      proc.once('exit', onExit)
    })
  }

  /**
   * Terminate a child process tree. Used both by `stop()` and by a failed
   * startup, so a half-spawned gateway can never be left behind.
   *
   * @param {import('node:child_process').ChildProcess} proc
   */
  async function terminateChild(proc) {
    const targetPid = proc.pid
    if (targetPid === undefined) return
    try {
      if (IS_WINDOWS) {
        await taskkillTree(targetPid)
      } else {
        proc.kill('SIGTERM')
      }
    } catch {
      // Fall through to the forced kill below.
    }
    const exited = await waitForExit(proc, STOP_GRACE_MS)
    if (exited) return
    try {
      proc.kill('SIGKILL')
    } catch {
      // Already gone between the timeout and here.
    }
    if (IS_WINDOWS) await taskkillTree(targetPid)
    await waitForExit(proc, 2_000)
  }

  /**
   * Spawn the bundled gateway and wait until it answers `/health`.
   *
   * @returns {Promise<object>}
   */
  async function doStart() {
    if (running) return snapshot()

    const existing = await probeHealth(ATTACH_PROBE_TIMEOUT_MS)
    if (existing.reachable) {
      if (isGatewayHealth(existing.json)) {
        attached = true
        owned = false
        running = true
        python = null
        pid = null
        startedAt = null
        lastError = null
        logger.info?.(`workbuddy-hub: attached to the gateway already listening on ${baseURL}`)
        return snapshot()
      }
      const message = `port ${port} is already used by another service (it answered /health but is not a WorkBuddy gateway); set WORKBUDDY_HUB_PORT to a free port`
      lastError = message
      logger.warn?.(`workbuddy-hub: ${message}`)
      throw new Error(message)
    }

    await mkdir(accountsDir, { recursive: true })
    await mkdir(usageDir, { recursive: true })
    const password = await ensurePanelPassword()
    const interpreter = await resolvePython()

    logLines.length = 0
    let starting = true
    /** @type {Error | null} */
    let spawnFailure = null

    const script = join(pythonDir, 'wb_proxy.py')
    // The panel password is passed as ONE argv in `--flag=value` form on
    // purpose. A random 24-char URL-safe password can legitimately start with
    // `-` (1 in 64); passed as a separate argv, argparse would read it as a
    // flag and exit 2. The `=` form is never treated as a missing value, and it
    // applies identically to a password file written by an earlier run.
    const args = [
      script,
      '--host=127.0.0.1',
      `--port=${port}`,
      `--accounts-dir=${accountsDir}`,
      `--usage-dir=${usageDir}`,
      `--panel-password=${password}`,
    ]

    const proc = spawn(interpreter.command, [...interpreter.args, ...args], {
      // Never run the gateway with its cwd inside the installed package: on
      // Windows a process whose cwd is in node_modules/<pkg> makes pnpm's
      // directory rename fail with EPERM during a plugin update, which leaves
      // the installed package half-removed (the bundle then cannot resolve).
      // The script path is absolute; dataDir already exists (mkdir above).
      cwd: dataDir,
      windowsHide: true,
      env: {
        ...process.env,
        ...childEnv,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    child = proc
    owned = true
    attached = false
    running = false
    python = interpreter.label
    pid = proc.pid ?? null
    startedAt = null
    lastError = null
    installExitHook(proc)

    const onStdoutLine = (line) => {
      pushLog(line)
    }
    const onStderrLine = (line) => {
      pushLog(line)
      if (!starting) return
      // Startup only: forward real trouble as WARN, ordinary boot chatter as
      // DEBUG (silent when the host logger has no debug channel).
      const safe = sanitizeLogLine(line)
      const alarming = STARTUP_WARN_PATTERN.test(line) && !STARTUP_BENIGN_PATTERN.test(line)
      try {
        if (alarming) logger.warn?.(`gateway: ${safe}`)
        else logger.debug?.(`gateway: ${safe}`)
      } catch {
        // A broken logger must not break the gateway.
      }
    }
    proc.stdout?.on('data', lineReader(onStdoutLine))
    proc.stderr?.on('data', lineReader(onStderrLine))
    proc.on('error', (error) => {
      spawnFailure = error instanceof Error ? error : new Error(String(error))
    })
    proc.once('exit', (code, signal) => {
      if (proc !== child) return
      if (stopping) return
      const wasRunning = running
      running = false
      owned = false
      attached = false
      pid = null
      python = null
      startedAt = null
      child = null
      stopExitHook()
      const suffix = signal ? ` (signal ${signal})` : ''
      const message = `gateway exited unexpectedly (code ${code === null ? 'unknown' : code})${suffix}`
      lastError = message
      if (wasRunning) logger.warn?.(`workbuddy-hub: ${message}`)
    })

    /** @type {string | null} */
    let failure = null
    const deadline = Date.now() + START_TIMEOUT_MS
    try {
      while (Date.now() < deadline) {
        if (spawnFailure !== null) {
          failure = `failed to start the gateway: ${spawnFailure.message}`
          break
        }
        if (proc.exitCode !== null) {
          failure = `gateway exited during startup (code ${proc.exitCode})`
          break
        }
        const probe = await probeHealth(HEALTH_REQUEST_TIMEOUT_MS)
        if (probe.reachable) {
          if (isGatewayHealth(probe.json)) {
            running = true
            owned = true
            attached = false
            pid = proc.pid ?? null
            startedAt = Date.now()
            lastError = null
            logger.info?.(`workbuddy-hub: gateway started on ${baseURL} (pid ${pid})`)
            return snapshot()
          }
          failure = `port ${port} is already used by another service; set WORKBUDDY_HUB_PORT to a free port`
          break
        }
        await delay(HEALTH_POLL_INTERVAL_MS)
      }
      if (failure === null) {
        failure = `gateway did not become healthy within ${START_TIMEOUT_MS / 1000}s`
      }
    } finally {
      starting = false
    }

    // Startup failed: never leave a half-spawned child behind.
    const tail = logTail(STARTUP_ERROR_TAIL_SIZE).join('\n')
    const message = tail === '' ? failure : `${failure}\n${tail}`.slice(0, ERROR_TAIL_MAX_CHARS)
    lastError = failure
    stopping = true
    try {
      await terminateChild(proc)
    } catch {
      // Best effort; the exit hook and taskkill already tried.
    } finally {
      stopping = false
      if (child === proc) resetRuntimeState()
    }
    throw new Error(message)
  }

  /**
   * @returns {object}
   */
  function snapshot() {
    return {
      running,
      attached,
      owned,
      port,
      python,
      pid,
      startedAt,
      lastError,
      log: logTail(LOG_TAIL_SIZE),
    }
  }

  /**
   * Start the gateway, or attach to the one already answering on the port.
   *
   * @returns {Promise<object>}
   */
  function start() {
    if (startPromise !== null) return startPromise
    startPromise = doStart().finally(() => {
      startPromise = null
    })
    return startPromise
  }

  /**
   * Healthy-if-running start used by the settings-card routes.
   *
   * @returns {Promise<object>}
   */
  async function ensure() {
    if (running) return snapshot()
    return start()
  }

  /**
   * Stop the gateway we own; detach (without killing) one we merely attached to.
   *
   * @returns {Promise<void>}
   */
  function stop() {
    if (stopPromise !== null) return stopPromise
    stopPromise = (async () => {
      const proc = child
      if (proc === null) {
        resetRuntimeState()
        return
      }
      if (!owned) {
        // Attached: the process belongs to someone else, so only forget it.
        resetRuntimeState()
        return
      }
      stopping = true
      try {
        await terminateChild(proc)
      } finally {
        stopping = false
        resetRuntimeState()
      }
    })().finally(() => {
      stopPromise = null
    })
    return stopPromise
  }

  /**
   * @returns {Promise<object>}
   */
  async function restart() {
    await stop()
    return start()
  }

  /**
   * Live gateway health, shaped for the status route. Never throws.
   *
   * @returns {Promise<{ ok: boolean, accounts?: number, accounts_ready?: number, realm?: string }>}
   */
  async function health() {
    const probe = await probeHealth(HEALTH_REQUEST_TIMEOUT_MS)
    if (!probe.reachable || !probe.json || typeof probe.json !== 'object') {
      return { ok: false }
    }
    const json = probe.json
    /** @type {{ ok: boolean, accounts?: number, accounts_ready?: number, realm?: string }} */
    const result = { ok: json.ok !== false }
    if (typeof json.accounts === 'number') result.accounts = json.accounts
    if (typeof json.accounts_ready === 'number') result.accounts_ready = json.accounts_ready
    if (typeof json.realm === 'string') result.realm = json.realm
    return result
  }

  /**
   * Perform the panel login and return a cached session token.
   *
   * @returns {Promise<string>}
   */
  async function panelToken() {
    if (cachedPanelToken !== null) return cachedPanelToken
    const password = await ensurePanelPassword()
    let response
    try {
      response = await fetch(`${baseURL}/panel/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ password }),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (error) {
      throw new Error(`gateway panel login failed: ${redactSecrets(error?.message ?? error)}`)
    }
    if (response.status !== 200) {
      throw new Error(`gateway panel login failed (HTTP ${response.status}); the gateway may have been started with a different panel password`)
    }
    let json = null
    try {
      json = await response.json()
    } catch {
      json = null
    }
    const token = typeof json?.token === 'string' ? json.token.trim() : ''
    if (token === '') throw new Error('gateway panel login failed: no session token returned')
    cachedPanelToken = token
    return token
  }

  /**
   * Issue one HTTP request against the gateway.
   *
   * With `panel:true`, a panel session is acquired as needed and a single 401
   * triggers one re-login + retry (the token dies whenever the gateway
   * restarts; the password does not).
   *
   * @param {string} path
   * @param {{ method?: string, body?: unknown, panel?: boolean, timeoutMs?: number }} [requestOptions]
   * @returns {Promise<{ status: number, json: any, text: string }>}
   */
  async function request(path, requestOptions = {}) {
    const method = requestOptions.method ?? 'GET'
    const timeoutMs = requestOptions.timeoutMs ?? 15_000
    const url = `${baseURL}${path.startsWith('/') ? path : `/${path}`}`
    let payload
    if (requestOptions.body !== undefined) {
      payload = JSON.stringify(requestOptions.body)
    }

    /** @param {string | null} token */
    const send = async (token) => {
      /** @type {Record<string, string>} */
      const headers = { accept: 'application/json' }
      if (payload !== undefined) headers['content-type'] = 'application/json'
      if (typeof token === 'string' && token !== '') headers['X-Panel-Token'] = token
      let response
      try {
        response = await fetch(url, {
          method,
          headers,
          ...(payload === undefined ? {} : { body: payload }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        const cause = error?.cause ?? error
        const code = typeof cause?.code === 'string' ? ` (${cause.code})` : ''
        throw new Error(`gateway request failed${code}: ${redactSecrets(error?.message ?? error)}`)
      }
      const text = await response.text()
      let json = null
      if (text !== '') {
        try {
          json = JSON.parse(text)
        } catch {
          json = null
        }
      }
      return { status: response.status, json, text }
    }

    if (requestOptions.panel !== true) return send(null)

    let result = await send(await panelToken())
    if (result.status === 401) {
      cachedPanelToken = null
      result = await send(await panelToken())
    }
    return result
  }

  return {
    baseURL,
    snapshot,
    start,
    ensure,
    stop,
    restart,
    health,
    request,
  }
}
