/**
 * Native browser tools for the user's ego lite browser.
 *
 * Each call runs a small operation inside a per-conversation ego Node session
 * (ego-browser nodejs --session ...). The session keeps the ego TaskSpace and
 * page handle, so later calls skip reconnecting and re-snapshotting.
 *
 * Everything lives in this one module so a local plugin reload picks up every
 * change; ego-side.js is read fresh on each call.
 */

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULT_PREFIX = 'DSH_EGO_RESULT '
const ERROR_PREFIX = 'DSH_EGO_ERROR '
const MAX_CHILD_OUTPUT = 4 * 1024 * 1024

function sideCode() {
  return readFileSync(join(HERE, 'ego-side.js'), 'utf8')
}

/** Ego task-space name for one DSH conversation. Stable across resumes of that conversation. */
function spaceNameFor(agentId, config = {}) {
  const prefix = typeof config?.spacePrefix === 'string' && config.spacePrefix.trim() ? config.spacePrefix.trim() : 'dsh-ego'
  const digest = createHash('sha256').update(String(agentId ?? 'adhoc')).digest('hex').slice(0, 16)
  return `${prefix}-${digest}`
}

/** Kept Node runtime id for one DSH conversation (a-z, 0-9, '-'). */
function sessionKeyFor(agentId) {
  const digest = createHash('sha256').update(String(agentId ?? 'adhoc')).digest('hex').slice(0, 16)
  return `dsh-${digest}`
}

/** Locate the ego-browser CLI. */
function egoCommand(config = {}) {
  if (typeof config?.command === 'string' && config.command.trim()) return config.command.trim()
  const home = process.env.USERPROFILE || process.env.HOME
  if (home) {
    const candidate = join(home, '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe')
    if (existsSync(candidate)) return candidate
    const unix = join(home, '.local', 'share', 'ego', 'active_version_dir', 'ego-browser')
    if (existsSync(unix)) return unix
  }
  return process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser'
}

/** Stop the kept Node session for one conversation; best-effort. */
async function stopEgoSession(agentId, config = {}) {
  await new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const child = spawn(egoCommand(config), ['nodejs', '--session', sessionKeyFor(agentId), '-e', 'process.exit()'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish()
    }, 5000)
    child.on('error', finish)
    child.on('close', finish)
  })
}

function findMarker(output, prefix) {
  let found = null
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith(prefix)) found = line.slice(prefix.length)
  }
  return found
}

/**
 * Run one operation payload through the ego-browser Node runtime of one conversation.
 * A unique module is written under the system temp directory because the session CLI's
 * stdin and console output are not reliable on every platform; the module's default
 * export is the operation result, printed as the script's last expression.
 */
async function runEgo({ payload, agentId, config = {}, signal, timeoutMs = 125000 }) {
  if (!payload || typeof payload !== 'object') throw new Error('ego browser payload is required')
  const withSpace = { ...payload, spaceName: spaceNameFor(agentId, config) }
  const sessionKey = sessionKeyFor(agentId)
  const tempDir = join(tmpdir(), 'dsh-ego-browser')
  mkdirSync(tempDir, { recursive: true, mode: 0o700 })
  const moduleFile = join(tempDir, `${sessionKey}-${Date.now()}-${randomBytes(4).toString('hex')}.mjs`)
  const moduleSource = 'const __payload = ' + JSON.stringify(withSpace) + ';\n' + sideCode()
  writeFileSync(moduleFile, moduleSource, { encoding: 'utf8', mode: 0o600 })
  const importScript = '(await import(' + JSON.stringify(pathToFileURL(moduleFile).href) + ')).default'
  const command = egoCommand(config)
  const args = [
    'nodejs',
    '--session', sessionKey,
    '--timeout-ms', String(Math.max(1000, Math.min(600000, timeoutMs - 5000))),
    '-e', importScript,
  ]

  return await new Promise((resolve, reject) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    const cleanupFile = () => {
      try { unlinkSync(moduleFile) } catch {}
    }
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      cleanupFile()
      fn(value)
    }
    const fail = (error) => finish(reject, error)
    const onAbort = () => {
      try { child.kill() } catch {}
      fail(new Error('ego browser call aborted'))
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      fail(new Error(`ego browser call timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    if (signal) {
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    child.on('error', (error) => fail(new Error(
      `cannot start ego-browser (${command}): ${error.message}. `
      + 'Install or open ego lite, or set config.command to the ego-browser CLI path.',
    )))
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_CHILD_OUTPUT) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_CHILD_OUTPUT) stderr += chunk
    })
    child.on('close', (code) => {
      if (settled) return
      const combined = stdout + '\n' + stderr
      const errorLine = findMarker(combined, ERROR_PREFIX)
      if (errorLine) {
        let message = errorLine
        try {
          const parsed = JSON.parse(errorLine)
          if (parsed && typeof parsed.message === 'string') message = parsed.message
        } catch {}
        fail(new Error(message))
        return
      }
      const resultLine = findMarker(combined, RESULT_PREFIX)
      if (!resultLine) {
        const tail = combined.replace(/\s+/g, ' ').trim().slice(-800)
        fail(new Error(`ego-browser returned no result (exit ${code})${tail ? ': ' + tail : ''}`))
        return
      }
      let result
      try {
        result = JSON.parse(resultLine)
      } catch (error) {
        fail(new Error('ego-browser returned malformed result: ' + error.message))
        return
      }
      if (!result || typeof result !== 'object' || typeof result.text !== 'string') {
        fail(new Error('ego-browser returned an unexpected result shape'))
        return
      }
      finish(resolve, { ...result, text: result.text })
    })
  })
}

export const name = 'dsh-ego-browser'
export const inject = ['tools']

const CALL_TIMEOUT_MS = 120000

const GUIDANCE = {
  section: 'dsh-ego-browser-tools',
  text: 'Browser tools drive the user\'s real ego lite browser (their profile and logins). '
    + 'For browser work use browser_open, browser_act, browser_read, and browser_finish instead of the ego-browser skill or CLI: '
    + 'do not write browser scripts or run ego-browser commands while these tools are available. '
    + 'Plan consecutive actions into one browser_act call and let it return refs; a goto step can open the page, so use browser_open only when you must see the page before planning. '
    + 'Only call browser_read when you need more page content. '
    + 'Use browser_screenshot when a canvas, map, chart or layout cannot be understood from the snapshot, or when the user asks to see the page. '
    + 'With browser_read mode "interactive" and changed: true, only elements that are new since the previous snapshot are returned. '
    + 'If a page needs a human (sign-in, CAPTCHA, 2FA), stop and ask the user to handle it in the ego browser window, then continue. '
    + 'When the browser goal is done, finish in the same batch with a final finish step (op: "finish", optional keep) or call browser_finish; keep only a result page the user should see.',
}

const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
    },
    required: ['ok', 'text'],
  },
  render: (_args, value) => [{ type: 'text', text: String(value.text ?? '') }],
}

const SCREENSHOT_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
      path: { type: 'string' },
      bytes: { type: 'integer' },
      width: { type: 'integer' },
      height: { type: 'integer' },
    },
    required: ['ok', 'text'],
  },
  render: (_args, value) => [{ type: 'text', text: String(value.text ?? '') }],
}

const STEP_OPS = ['click', 'dblclick', 'hover', 'fill', 'press', 'select', 'goto', 'scroll', 'wait', 'eval', 'download', 'finish']

const STEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    op: {
      type: 'string',
      enum: STEP_OPS,
      description: 'Action to run: click, dblclick, hover, fill, press, select, goto, scroll, wait, eval, download, or finish (end the browser task in this batch; optional keep).',
    },
    ref: { type: 'integer', description: 'Element ref number from a snapshot, for example 6 for @6.' },
    target: {
      type: 'string',
      description: 'Any ego element target: "@6", loc=role:button[name="Save"], text=Save, or a CSS selector. Alternative to ref/selector.',
    },
    selector: { type: 'string', description: 'CSS selector for the element (alternative to ref/target). For download: CSS selector of the link (or an element containing a link) to download.' },
    value: { type: 'string', description: 'Text for fill, or the option for select.' },
    key: { type: 'string', description: 'Key or chord for press, for example Enter or ControlOrMeta+L.' },
    url: { type: 'string', description: 'Destination for goto, or the file URL for download.' },
    js: {
      type: 'string',
      description: 'For eval: JavaScript expression or function to run in the page (its return value is reported). For wait: expression/function that must become truthy.',
    },
    waitFor: { type: 'string', description: 'CSS selector to wait for (visible by default).' },
    hidden: { type: 'boolean', description: 'With waitFor: wait until the element is hidden/detached instead of visible.' },
    text: { type: 'string', description: 'With wait: wait until the page body text includes this string.' },
    urlContains: { type: 'string', description: 'With wait: wait until the page URL includes this string.' },
    dy: { type: 'number', description: 'Pixels for scroll (default 600, positive scrolls down).' },
    clearFirst: { type: 'boolean', description: 'For fill: clear the field before typing (default true).' },
    timeoutMs: { type: 'number', description: 'Optional wait/action timeout in milliseconds.' },
    label: { type: 'string', description: 'Optional 3-6 word human-readable action label.' },
    force: { type: 'boolean', description: 'For click/dblclick/hover: bypass pointer interception checks (use when an overlay blocks the element).' },
    saveAs: {
      type: 'string',
      description: 'For download, or click/dblclick: absolute path (with forward slashes) to save the file, e.g. "D:/notes/report.pdf". For click it waits for a download to start before clicking; download resolves url (or selector) into the link address, opens it in a short-lived page, and saves the download.',
    },
    referer: { type: 'string', description: 'For download: optional Referer header; defaults to the current page URL.' },
    keep: {
      type: 'array',
      items: { type: 'string' },
      description: 'For finish: page labels to leave open for the user (e.g. ["p1"]); omit or [] closes this task\'s pages.',
    },
  },
  required: ['op'],
}

function safeAgentId(exec) {
  const id = exec?.agent?.id
  return typeof id === 'string' && id ? id : 'adhoc'
}

function numOrUndefined(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : undefined
}

export function apply(ctx, config = {}) {
  const cfg = {
    command: typeof config?.command === 'string' ? config.command : undefined,
    spacePrefix: typeof config?.spacePrefix === 'string' ? config.spacePrefix : undefined,
  }

  const call = (exec, payload) => runEgo({
    payload,
    agentId: safeAgentId(exec),
    config: cfg,
    signal: exec?.signal,
    timeoutMs: CALL_TIMEOUT_MS,
  })

  const tools = [
    {
      name: 'browser_open',
      description:
        'Open a URL in the user\'s real ego lite browser (their own profile and logins) and return a compact snapshot: '
        + 'page title, URL, and interactive elements with @refs. Reuses this conversation\'s dedicated browser tab. '
        + 'Call once before browser_act unless you already have refs. Use a "wait" step in browser_act if the page loads content late.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', description: 'Absolute URL or domain to open.' },
          limit: { type: 'integer', description: 'Maximum interactive elements to return (default 50, max 300).' },
        },
        required: ['url'],
      },
      output: OUTPUT,
      host: 'independent',
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      presentCall(args) {
        try {
          return { card: 'generic', title: `Open ${String(args?.url ?? '')}`, kind: 'read', rawInput: args }
        } catch {
          return undefined
        }
      },
      async execute(args, exec) {
        if (!args || typeof args !== 'object') throw new Error('browser_open needs arguments')
        if (typeof args.url !== 'string' || !args.url.trim()) throw new Error('browser_open needs a non-empty url')
        if (args.limit !== undefined && numOrUndefined(args.limit) === undefined) throw new Error('limit must be a number')
        return await call(exec, { op: 'open', url: args.url, limit: numOrUndefined(args.limit) })
      },
    },
    {
      name: 'browser_act',
      description:
        'Run one or more actions on this conversation\'s browser page in a single call, waiting inside the tool and returning compact results plus a fresh snapshot. '
        + 'Each step object has op and the fields it needs: '
        + 'click/dblclick/hover (ref, target, or selector); click/dblclick can add saveAs (absolute file path) to capture the download it triggers; fill (ref/target/selector + value); press (key, optional target); select (ref/target/selector + value); '
        + 'goto (url); scroll (dy); wait (waitFor CSS selector visible, or waitFor+hidden:true, or text, or urlContains, or js); '
        + 'eval (js run in the page; its return value is reported); download (saveAs + url or selector: resolve the link address, open it in a short-lived page with the current page as referer, and save the file it downloads); finish (optional keep page labels; ends the browser task; only run as the last step). '
        + 'Element refs are the numbers from the latest snapshot (@6 -> ref 6). target accepts any ego element target such as "@6", loc=role:button[name="Save"], text=Save, or a CSS selector. '
        + 'Steps run in order and stop at the first failure; on failure the result names the failing step and returns a fresh snapshot so you can recover. '
        + 'Put consecutive actions in one call; after an action that navigates or loads something, include a wait step for what you expect. '
        + 'Returns action results, title, URL, and interactive @refs (limit: default 50, max 300); a finish step closes pages and returns no snapshot. If a popup opened, the page switches to it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          steps: {
            type: 'array',
            description: 'Ordered actions to run in this one call (at most 100).',
            items: STEP_SCHEMA,
          },
          limit: { type: 'integer', description: 'Maximum interactive elements to return after the steps (default 50, max 300).' },
        },
        required: ['steps'],
      },
      output: OUTPUT,
      host: 'independent',
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      presentCall(args) {
        try {
          const steps = Array.isArray(args?.steps) ? args.steps : []
          return { card: 'generic', title: `Browser actions (${steps.length})`, kind: 'execute', rawInput: args }
        } catch {
          return undefined
        }
      },
      async execute(args, exec) {
        if (!args || !Array.isArray(args.steps)) throw new Error('browser_act needs a steps array')
        if (args.steps.length === 0) return await call(exec, { op: 'read', mode: 'interactive', limit: numOrUndefined(args.limit) })
        if (args.steps.length > 100) throw new Error('at most 100 steps per browser_act call')
        const result = await call(exec, {
          op: 'act',
          steps: args.steps.map((step) => {
            if (!step || typeof step !== 'object') throw new Error('each step must be an object')
            if (typeof step.op !== 'string' || !step.op) throw new Error('each step needs an op')
            return step
          }),
          limit: numOrUndefined(args.limit),
        })
        if (result.ok && result.text.includes('pages closed')) {
          stopEgoSession(safeAgentId(exec), cfg).catch(() => {})
        }
        return result
      },
    },
    {
      name: 'browser_read',
      description:
        'Read this conversation\'s browser page in a compact form. mode "interactive" (default) returns title, URL, and interactive elements with @refs up to limit (default 60, max 300). '
        + 'With changed: true in interactive mode, returns only elements that are new since the previous snapshot (use after browser_act to see what changed). '
        + 'mode "text" returns the visible page text (or the selected element\'s text when selector is given) up to maxChars (default 6000, cap 30000). '
        + 'Use text when you need to read content, interactive when you need to act.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['interactive', 'text'], description: 'Snapshot kind (default interactive).' },
          changed: { type: 'boolean', description: 'For interactive mode: return only elements new since the previous snapshot.' },
          selector: { type: 'string', description: 'For text mode: CSS selector of the element whose text to read.' },
          maxChars: { type: 'integer', description: 'For text mode: maximum characters to return (default 6000, cap 30000).' },
          limit: { type: 'integer', description: 'For interactive mode: maximum interactive elements to return (default 60, max 300).' },
        },
      },
      output: OUTPUT,
      host: 'independent',
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      presentCall(args) {
        try {
          return { card: 'generic', title: `Read page (${String(args?.mode ?? 'interactive')})`, kind: 'read', rawInput: args }
        } catch {
          return undefined
        }
      },
      async execute(args, exec) {
        if (args && typeof args !== 'object') throw new Error('browser_read arguments must be an object')
        const a = args ?? {}
        if (a.mode !== undefined && a.mode !== 'interactive' && a.mode !== 'text') throw new Error('mode must be "interactive" or "text"')
        return await call(exec, {
          op: 'read',
          mode: a.mode,
          changed: a.changed === true,
          selector: typeof a.selector === 'string' ? a.selector : undefined,
          maxChars: numOrUndefined(a.maxChars),
          limit: numOrUndefined(a.limit),
        })
      },
    },
    {
      name: 'browser_screenshot',
      description:
        'Capture this conversation\'s browser page as a PNG and return its file path and size. '
        + 'Use for canvases, maps, charts, visual layout checks, or when the user asks to see the page; snapshot/read is cheaper for plain text. '
        + 'Saves to the given absolute path, or to the system temp folder when path is omitted. fullPage captures the whole scrollable page. '
        + 'Afterward you can view the file with read_image(path).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Absolute output path ending in .png; omit to save in the system temp folder.' },
          fullPage: { type: 'boolean', description: 'Capture the whole scrollable page instead of the viewport.' },
          scale: { type: 'string', description: 'Optional output scale mode; "css" (default) uses CSS-pixel sizing.' },
        },
      },
      output: SCREENSHOT_OUTPUT,
      host: 'independent',
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      presentCall() {
        return { card: 'generic', title: 'Browser screenshot', kind: 'read' }
      },
      async execute(args, exec) {
        if (args && typeof args !== 'object') throw new Error('browser_screenshot arguments must be an object')
        const a = args ?? {}
        if (a.path !== undefined && (typeof a.path !== 'string' || !a.path.trim())) throw new Error('path must be a non-empty string')
        if (a.scale !== undefined && typeof a.scale !== 'string') throw new Error('scale must be a string')
        return await call(exec, {
          op: 'screenshot',
          path: typeof a.path === 'string' ? a.path : undefined,
          fullPage: a.fullPage === true,
          scale: typeof a.scale === 'string' ? a.scale : undefined,
        })
      },
    },
    {
      name: 'browser_finish',
      description:
        'Finish this conversation\'s browser task in ego lite. Closes this conversation\'s browser pages unless keep lists page labels to leave open for the user '
        + '(for example ["p1"] when the user should see the result). Call once when the browser goal is complete.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          keep: {
            type: 'array',
            items: { type: 'string' },
            description: 'Page labels to keep open for the user, for example ["p1"]. Omit or pass [] to close all of this task\'s pages.',
          },
        },
      },
      output: OUTPUT,
      host: 'independent',
      timeoutMs: CALL_TIMEOUT_MS + 5000,
      presentCall() {
        return { card: 'generic', title: 'Finish browser task', kind: 'other' }
      },
      async execute(args, exec) {
        const keep = Array.isArray(args?.keep) ? args.keep.filter((v) => typeof v === 'string' && v) : []
        const result = await call(exec, { op: 'finish', keep })
        if (result.ok && result.text.startsWith('Finished')) {
          stopEgoSession(safeAgentId(exec), cfg).catch(() => {})
        }
        return result
      },
    },
  ]

  const registerEffect = (fn) => {
    if (typeof ctx.effect === 'function') return ctx.effect(fn)
    return fn()
  }

  for (const tool of tools) registerEffect(() => ctx.tools.register(tool))

  // Cross-version prompt guidance: only newer DSH reads a tool's `guidance`
  // field, so register the same text through the systemPrompt service, which
  // exists in every supported DSH version (0.2.2.x through 0.3.x).
  let systemPrompt
  try {
    systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  } catch {}
  if (!systemPrompt) {
    try { systemPrompt = ctx.systemPrompt } catch {}
  }
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    registerEffect(() => systemPrompt.section({
      name: GUIDANCE.section,
      order: 3000,
      interpolate: false,
      text: GUIDANCE.text,
    }))
  }
}
