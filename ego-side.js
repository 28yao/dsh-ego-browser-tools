// Executed inside the ego-browser Node session. `__payload` is defined by the caller.
// Always returns { ok: boolean, text: string }.

const state = globalThis.__dshEgoState || (globalThis.__dshEgoState = {
  spaceName: null,
  task: null,
  page: null,
  lastRefs: null,
});

const INTERACTIVE_LIMIT_DEFAULT = 50;
const TEXT_LIMIT_DEFAULT = 6000;

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function short(value, max) {
  const s = String(value == null ? '' : value);
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 3)) + '...';
}

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function targetOf(step) {
  if (typeof step.target === 'string' && step.target.trim()) return step.target.trim();
  if (step.ref !== undefined && step.ref !== null && /^\d+$/.test(String(step.ref))) return '@' + String(step.ref);
  if (typeof step.selector === 'string' && step.selector.trim()) return step.selector.trim();
  throw new Error('missing element target: provide ref, target, or selector');
}

function timeoutOf(step, fallback) {
  const n = Number(step.timeoutMs);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(55000, Math.trunc(n));
}

function roleOf(body) {
  const m = body.match(/^([A-Za-z][\w-]*)/);
  if (!m) return 'element';
  const role = m[1].toLowerCase();
  return role === 'anchor' ? 'link' : role;
}

function refOf(body) {
  const m = body.match(/\[ref=(\d+)/);
  return m ? Number(m[1]) : null;
}

function locOf(body) {
  const idx = body.indexOf('loc=');
  return idx < 0 ? '' : body.slice(idx + 4);
}

function unquote(s) {
  return s.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function namedLabel(body) {
  const loc = locOf(body);
  if (loc.startsWith('role:')) {
    const m = loc.match(/(?:\[|,)\s*(?:name|description)="((?:[^"\\]|\\.)*)"/);
    if (m) return unquote(m[1]);
  }
  const inline = body.match(/^[A-Za-z][\w-]*\s+"((?:[^"\\]|\\.)*)"/);
  if (inline) return unquote(inline[1]);
  return '';
}

function descendantText(node, budget) {
  let out = '';
  for (const child of node.children) {
    if (out.length >= budget) break;
    const body = child.body;
    const m = body.match(/^text\s+"((?:[^"\\]|\\.)*)"$/);
    if (m && child.children.length === 0) {
      const piece = contract(unquote(m[1]));
      if (piece) out += (out ? ' ' : '') + piece;
    } else if (child.children.length > 0) {
      const nested = descendantText(child, budget - out.length);
      if (nested) out += (out ? ' ' : '') + nested;
    }
  }
  return out;
}

function contract(s) {
  return cleanText(s);
}

function looksLikeFunctionSource(js) {
  const s = String(js).trim();
  return /^(?:async\s+)?function\b/.test(s)
    || /^(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(s);
}

function pageExpr(js) {
  const s = String(js).trim();
  return looksLikeFunctionSource(s) ? '(' + s + ')()' : s;
}

function fallbackLoc(body) {
  let s = body;
  s = s.replace(/\[ref=\d+[,\s]*/g, '');
  s = s.replace(/,\s*url=.*$/i, '');
  s = s.replace(/\s*\]\s*$/, '');
  return short(cleanText(s), 110);
}

function formatRef(node) {
  const ref = refOf(node.body);
  const role = roleOf(node.body);
  let label = namedLabel(node.body);
  if (!label) label = descendantText(node, 90);
  let line = '@' + ref + ' ' + role;
  if (label) line += ' "' + short(cleanText(label), 100) + '"';
  else {
    const loc = fallbackLoc(node.body);
    if (loc && loc !== role) line += ' (' + loc + ')';
  }
  return line;
}

function buildTree(snapshotText) {
  const rows = [];
  for (const raw of String(snapshotText == null ? '' : snapshotText).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) continue;
    rows.push({ indent, body: raw.trim() });
  }
  const root = { indent: -1, body: '', children: [] };
  const stack = [root];
  for (const row of rows) {
    while (stack.length > 1 && stack[stack.length - 1].indent >= row.indent) stack.pop();
    const node = { indent: row.indent, body: row.body, children: [] };
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root;
}

function collectRefs(tree) {
  const out = [];
  (function walk(node) {
    for (const child of node.children) {
      if (refOf(child.body) !== null) out.push(formatRef(child));
      walk(child);
    }
  })(tree);
  return out;
}

async function pageInfo(page) {
  let title = '';
  let url = '';
  try { title = await page.title(); } catch {}
  try { url = await page.url(); } catch {}
  return { title: short(cleanText(title) || '(no title)', 200), url: short(String(url || ''), 300) };
}

async function renderInteractive(page, limit, heading) {
  const snap = await page.snapshot({ scope: 'full_page' });
  const lines = collectRefs(buildTree(snap));
  state.lastRefs = lines.slice();
  const shown = lines.slice(0, limit);
  const { title, url } = await pageInfo(page);
  const out = [];
  if (heading) out.push(heading);
  out.push('title: ' + title);
  out.push('url: ' + url);
  if (shown.length === 0) out.push('elements: none');
  else {
    out.push('elements (' + shown.length + (lines.length > shown.length ? ' of ' + lines.length : '') + '):');
    out.push(...shown);
  }
  return out.join('\n');
}

async function renderChanged(page, limit, heading) {
  const snap = await page.snapshot({ scope: 'full_page' });
  const lines = collectRefs(buildTree(snap));
  const previous = state.lastRefs;
  const seen = new Set(previous || []);
  const changed = lines.filter((line) => !seen.has(line));
  state.lastRefs = lines.slice();
  const { title, url } = await pageInfo(page);
  const out = [];
  if (heading) out.push(heading);
  out.push('title: ' + title);
  out.push('url: ' + url);
  const shown = changed.slice(0, limit);
  if (shown.length === 0) out.push('elements: no change since last snapshot');
  else {
    out.push('elements changed (' + shown.length + (changed.length > shown.length ? ' of ' + changed.length : '') + '):');
    out.push(...shown);
  }
  return out.join('\n');
}

async function ensureTask(spaceName) {
  if (state.task && state.spaceName === spaceName) return state.task;
  state.task = null;
  state.page = null;
  const spaces = await listTaskSpaces();
  const entry = spaces.find((s) => s.name === spaceName);
  let task;
  if (!entry) task = await createTaskSpace(spaceName);
  else if (entry.ownership === 'agentDelegatedToUser') task = await takeOverTaskSpace(spaceName);
  else if (entry.ownership === 'user') task = await claimTaskSpace(spaceName);
  else task = await useTaskSpace(spaceName);
  state.task = task;
  state.spaceName = spaceName;
  return task;
}

async function ensurePage(task) {
  if (state.page) return state.page;
  const tabs = await task.tabs();
  const labelled = tabs.filter((tab) => tab.label);
  const chosen = labelled.find((tab) => tab.active) || labelled[labelled.length - 1];
  if (chosen) {
    state.page = task.page(chosen.label);
    return state.page;
  }
  state.page = await task.newPage();
  return state.page;
}

function describeStep(step, extra) {
  const op = String(step.op || '?');
  if (op === 'eval') return 'eval => ' + short(extra == null ? 'null' : JSON.stringify(extra), 2000);
  if (op === 'goto') return 'goto ' + short(String(step.url || ''), 160) + (extra ? ' (' + extra + ')' : '');
  if (op === 'wait') return 'wait (' + short(String(step.waitFor || step.text || step.urlContains || step.js || ''), 80) + ')';
  if (op === 'fill') return 'fill ' + (step.ref !== undefined ? '@' + step.ref : short(String(step.target || step.selector || ''), 80)) + ' = ' + JSON.stringify(short(String(step.value == null ? '' : step.value), 60));
  if (op === 'press') return 'press ' + (step.ref !== undefined ? '@' + step.ref + ' ' : step.target || step.selector ? short(String(step.target || step.selector), 60) + ' ' : '') + JSON.stringify(String(step.key || ''));
  if (op === 'select') return 'select ' + (step.ref !== undefined ? '@' + step.ref : short(String(step.target || step.selector || ''), 80)) + ' = ' + JSON.stringify(short(String(step.value == null ? '' : step.value), 60));
  if (op === 'scroll') return 'scroll ' + Number(step.dy == null ? 600 : step.dy);
  const target = step.ref !== undefined ? '@' + step.ref : short(String(step.target || step.selector || ''), 80);
  return op + ' ' + target + (extra ? ' (' + extra + ')' : '');
}

async function doStep(page, step) {
  const op = String(step.op || '');
  if (op === 'click' || op === 'dblclick' || op === 'hover') {
    const target = targetOf(step);
    const opts = { timeout: timeoutOf(step, 5000) };
    if (step.label) opts.label = String(step.label);
    if (step.force) opts.force = true;
    if (op === 'dblclick') opts.clickCount = 2;
    if (step.saveAs) {
      if (op === 'hover') throw new Error('saveAs needs click or dblclick');
      const savePath = String(step.saveAs);
      const waitForDownload = (targetPage) => targetPage.waitForEvent('download', { timeout: timeoutOf(step, 30000) })
        .then((download) => ({ ok: true, download, page: targetPage }), (error) => ({ ok: false, error, page: targetPage }));
      const waits = [waitForDownload(page)];
      const receipt = await page.click(target, opts);
      const popupPages = [];
      if (receipt && Array.isArray(receipt.popups) && receipt.popups.length > 0) {
        for (const entry of receipt.popups) {
          if (entry && entry.label) {
            const popupPage = state.task.page(entry.label);
            popupPages.push(popupPage);
            waits.push(waitForDownload(popupPage));
          }
        }
      }
      const outcome = await Promise.race(waits);
      if (outcome.ok) {
        const download = outcome.download;
        await download.saveAs(savePath);
        if (outcome.page !== page) {
          try { await outcome.page.close() } catch {}
        }
        return 'saved ' + short(download.suggestedFilename(), 80) + ' -> ' + savePath;
      }
      const reason = short(String((outcome.error && outcome.error.message) || outcome.error), 240);
      const popupPage = popupPages[popupPages.length - 1];
      if (popupPage) {
        try { await popupPage.waitForLoadState(); } catch {}
        state.page = popupPage;
        throw new Error('download did not start (' + reason + '); opened popup ' + (popupPage.label || ''));
      }
      throw new Error('download did not start: ' + reason);
    }
    const receipt = op === 'hover' ? await page.hover(target, opts) : await page.click(target, opts);
    if (op !== 'hover' && receipt && Array.isArray(receipt.popups) && receipt.popups.length > 0) {
      const entry = receipt.popups[receipt.popups.length - 1];
      if (entry && entry.label) {
        const next = state.task.page(entry.label);
        try { await next.waitForLoadState(); } catch {}
        state.page = next;
        return 'popup ' + entry.label;
      }
    }
    return undefined;
  }
  if (op === 'fill') {
    const target = targetOf(step);
    if (step.value === undefined || step.value === null) throw new Error('fill needs value');
    await page.fill(target, String(step.value), {
      clearFirst: step.clearFirst === undefined ? true : Boolean(step.clearFirst),
      timeout: timeoutOf(step, 5000),
    });
    return undefined;
  }
  if (op === 'press') {
    if (!step.key) throw new Error('press needs key');
    const hasTarget = step.ref !== undefined && step.ref !== null || (typeof step.target === 'string' && step.target.trim()) || (typeof step.selector === 'string' && step.selector.trim());
    if (hasTarget) await page.press(targetOf(step), String(step.key), { timeout: timeoutOf(step, 5000) });
    else await page.keyboard.press(String(step.key));
    return undefined;
  }
  if (op === 'select') {
    const target = targetOf(step);
    if (step.value === undefined || step.value === null) throw new Error('select needs value');
    await page.selectOption(target, String(step.value), { timeout: timeoutOf(step, 5000) });
    return undefined;
  }
  if (op === 'scroll') {
    const dy = Number.isFinite(Number(step.dy)) ? Number(step.dy) : 600;
    await page.evaluate((delta) => window.scrollBy(0, delta), dy);
    return undefined;
  }
  if (op === 'goto') {
    if (!step.url) throw new Error('goto needs url');
    let url = String(step.url);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    await page.goto(url, { timeout: timeoutOf(step, 20000) });
    return undefined;
  }
  if (op === 'wait') {
    const timeout = timeoutOf(step, 8000);
    if (typeof step.waitFor === 'string' && step.waitFor.trim()) {
      await page.waitForSelector(step.waitFor.trim(), { state: step.hidden ? 'hidden' : 'visible', timeout });
      return undefined;
    }
    if (typeof step.text === 'string' && step.text) {
      await page.waitForFunction((needle) => {
        const text = document.body ? (document.body.innerText || '') : '';
        return text.includes(needle);
      }, String(step.text), { timeout });
      return undefined;
    }
    if (typeof step.urlContains === 'string' && step.urlContains) {
      await page.waitForFunction((needle) => location.href.includes(needle), String(step.urlContains), { timeout });
      return undefined;
    }
    if (typeof step.js === 'string' && step.js.trim()) {
      await page.waitForFunction(pageExpr(step.js), undefined, { timeout });
      return undefined;
    }
    throw new Error('wait needs one of waitFor (CSS selector), text, urlContains, or js');
  }
  if (op === 'eval') {
    if (typeof step.js !== 'string' || !step.js.trim()) throw new Error('eval needs js');
    const value = await page.evaluate(pageExpr(step.js));
    return value === undefined ? null : value;
  }
  if (op === 'download') {
    if (!step.saveAs) throw new Error('download needs saveAs (absolute path)');
    const task = state.task;
    if (!task) throw new Error('no browser task');
    const baseUrl = await page.url();
    let targetUrl = typeof step.url === 'string' && step.url.trim() ? step.url.trim() : '';
    if (!targetUrl) {
      if (typeof step.selector !== 'string' || !step.selector.trim()) throw new Error('download needs url or selector');
      const selector = step.selector.trim();
      targetUrl = await page.evaluate((sel) => {
        const els = [...document.querySelectorAll(sel)];
        const visible = els.find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }) || els[0];
        if (!visible) return null;
        const link = visible.tagName === 'A' && visible.href ? visible : visible.querySelector('a[href]');
        return link ? link.href : (visible.href || null);
      }, selector);
      if (!targetUrl) throw new Error('download selector matched no link: ' + selector);
    }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(targetUrl)) targetUrl = new URL(targetUrl, baseUrl).href;
    const timeout = timeoutOf(step, 30000);
    const dlPage = await task.newPage();
    const dlWait = dlPage.waitForEvent('download', { timeout })
      .then((download) => ({ ok: true, download }), (error) => ({ ok: false, error }));
    let gotoError = null;
    try {
      await dlPage.goto(targetUrl, {
        timeout,
        referer: typeof step.referer === 'string' && step.referer ? step.referer : baseUrl,
      });
    } catch (error) {
      gotoError = error;
    }
    const outcome = await dlWait;
    if (!outcome.ok) {
      let title = '';
      let url = targetUrl;
      let text = '';
      try { title = await dlPage.title(); } catch {}
      try { url = await dlPage.url(); } catch {}
      try { text = await dlPage.evaluate(() => (document.body ? (document.body.innerText || '').slice(0, 300) : '')); } catch {}
      state.page = dlPage;
      throw new Error('download did not start'
        + (gotoError ? ' (goto: ' + short(String((gotoError && gotoError.message) || gotoError), 160) + ')' : '')
        + '; page: ' + short(cleanText(title), 80) + ' | ' + short(url, 160)
        + (text ? ' | ' + short(cleanText(text), 220) : ''));
    }
    const savePath = String(step.saveAs);
    await outcome.download.saveAs(savePath);
    const name = outcome.download.suggestedFilename();
    try { await dlPage.close(); } catch {}
    return 'saved ' + short(name, 80) + ' -> ' + savePath;
  }
  throw new Error('unknown op: ' + (op || '(empty)'));
}

async function runAct(payload) {
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  if (steps.length > 100) throw new Error('too many steps in one call (max 100)');
  const task = await ensureTask(payload.spaceName);
  let page = await ensurePage(task);
  state.task = task;
  const results = [];
  let failed = null;
  let finished = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] || {};
    if (String(step.op || '') === 'finish') {
      try {
        const keep = Array.isArray(step.keep) ? step.keep.filter((v) => typeof v === 'string' && v) : [];
        await task.finish({ keep });
        state.task = null;
        state.page = null;
        results.push('finish (' + (keep.length ? 'kept ' + keep.join(', ') : 'pages closed') + ')');
        finished = true;
      } catch (error) {
        failed = { index: i, op: 'finish', message: String((error && error.message) || error) };
      }
      break;
    }
    let extra;
    try {
      extra = await doStep(page, step);
      if (step.op === 'eval') extra = extra; // value kept for the result line
      results.push(describeStep(step, extra));
    } catch (error) {
      const message = String((error && error.message) || error);
      if (/closed|disconnected|target closed|No such target|No target with given id/i.test(message)) state.page = null;
      if (/user.{0,12}control|taken over|delegat|ownership/i.test(message)) {
        state.task = null;
        state.page = null;
      }
      failed = { index: i, op: String(step.op || ''), message };
      if (state.page) page = state.page;
      break;
    }
    page = state.page || page;
  }
  const limit = clampInt(payload.limit, INTERACTIVE_LIMIT_DEFAULT, 1, 300);
  const heading = failed
    ? 'FAILED at step ' + failed.index + ' (' + failed.op + '): ' + short(failed.message, 400)
    : 'ok (' + results.length + ' step' + (results.length === 1 ? '' : 's') + ')';
  const lines = [heading];
  if (results.length) lines.push(...results.map((r) => '  ' + r));
  if (finished) return { ok: !failed, text: short(lines.join('\n'), 12000) };
  let snapshotText = '';
  try {
    snapshotText = await renderInteractive(page, limit);
  } catch (error) {
    snapshotText = 'snapshot unavailable: ' + short(String((error && error.message) || error), 300);
  }
  const out = lines.join('\n') + (snapshotText ? '\n\n' + snapshotText : '');
  return { ok: !failed, text: short(out, 12000) };
}

async function runOpen(payload) {
  if (typeof payload.url !== 'string' || !payload.url.trim()) throw new Error('provide url');
  let url = payload.url.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
  const task = await ensureTask(payload.spaceName);
  const page = await ensurePage(task);
  state.task = task;
  await page.goto(url, { timeout: timeoutOf({ timeoutMs: payload.timeoutMs }, 20000) });
  const limit = clampInt(payload.limit, INTERACTIVE_LIMIT_DEFAULT, 1, 300);
  const text = await renderInteractive(page, limit);
  return { ok: true, text: short(text, 12000) };
}

async function runRead(payload) {
  const task = await ensureTask(payload.spaceName);
  const page = await ensurePage(task);
  state.task = task;
  const mode = payload.mode === 'text' ? 'text' : 'interactive';
  if (mode === 'interactive') {
    if (payload.changed) {
      const limit = clampInt(payload.limit, 60, 1, 300);
      return { ok: true, text: short(await renderChanged(page, limit), 12000) };
    }
    const limit = clampInt(payload.limit, 60, 1, 300);
    return { ok: true, text: short(await renderInteractive(page, limit), 12000) };
  }
  const maxChars = clampInt(payload.maxChars, TEXT_LIMIT_DEFAULT, 100, 30000);
  let raw;
  if (typeof payload.selector === 'string' && payload.selector.trim()) {
    const selector = payload.selector.trim();
    raw = await page.evaluate((s) => {
      const el = document.querySelector(s);
      return el ? (el.innerText || el.textContent || '') : null;
    }, selector);
    if (raw === null || raw === undefined) throw new Error('selector matched nothing: ' + selector);
  } else {
    raw = await page.evaluate(() => (document.body ? (document.body.innerText || '') : ''));
  }
  const { title, url } = await pageInfo(page);
  let text = String(raw).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const truncated = text.length > maxChars;
  if (truncated) text = text.slice(0, maxChars) + '\n...[truncated]';
  const out = 'title: ' + title + '\nurl: ' + url + '\n\ntext:\n' + text;
  return { ok: true, text: out };
}

async function runScreenshot(payload) {
  const task = await ensureTask(payload.spaceName);
  const page = await ensurePage(task);
  state.task = task;
  const { mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const fullPage = payload.fullPage === true;
  const scale = typeof payload.scale === 'string' && payload.scale ? payload.scale : 'css';
  const savedPath = typeof payload.path === 'string' && payload.path.trim()
    ? payload.path.trim()
    : join(tmpdir(), 'dsh-ego-browser', `${payload.spaceName}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
  const parent = savedPath.replace(/[\\/]+$/, '').split(/[\\/]/).slice(0, -1).join('/');
  if (parent) {
    try { await mkdir(parent, { recursive: true }) } catch (error) {
      throw new Error('cannot create screenshot directory for ' + parent + ': ' + short(String((error && error.message) || error), 160));
    }
  }
  let shot;
  try {
    shot = await page.screenshot({ path: savedPath, fullPage, scale });
  } catch (firstError) {
    // Some Chromium builds throttle a minimized window's surface capture. Retry through raw CDP,
    // which captures from the renderer and also works while the window is minimized.
    const { writeFile } = await import('node:fs/promises');
    const captured = await page.cdp('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: fullPage,
    }, { timeout: 15000 });
    if (!captured || typeof captured.data !== 'string' || !captured.data) throw firstError;
    await writeFile(savedPath, Buffer.from(captured.data, 'base64'));
    shot = savedPath;
  }
  const { stat } = await import('node:fs/promises');
  const info = await stat(shot);
  const width = typeof payload.width === 'number' && Number.isFinite(payload.width) ? Math.trunc(payload.width) : null;
  const height = typeof payload.height === 'number' && Number.isFinite(payload.height) ? Math.trunc(payload.height) : null;
  const shotResult = {
    ok: true,
    text: 'Screenshot saved to ' + savedPath + ' (' + info.size + ' bytes'
      + (width && height ? ', ' + width + 'x' + height : '')
      + ')',
    path: savedPath,
    bytes: info.size,
  };
  if (width) shotResult.width = width;
  if (height) shotResult.height = height;
  return shotResult;
}

async function runFinish(payload) {
  let task = state.task && state.spaceName === payload.spaceName ? state.task : null;
  if (!task) {
    const spaces = await listTaskSpaces();
    const entry = spaces.find((s) => s.name === payload.spaceName);
    if (entry) {
      if (entry.ownership === 'agentDelegatedToUser') task = await takeOverTaskSpace(payload.spaceName);
      else if (entry.ownership === 'user') task = await claimTaskSpace(payload.spaceName);
      else task = await useTaskSpace(payload.spaceName);
    }
  }
  if (!task) {
    state.task = null;
    state.page = null;
    return { ok: true, text: 'No open browser space for this conversation.' };
  }
  const keep = Array.isArray(payload.keep) ? payload.keep.filter((v) => typeof v === 'string' && v) : [];
  await task.finish({ keep });
  state.task = null;
  state.page = null;
  return {
    ok: true,
    text: keep.length ? 'Finished; kept pages: ' + keep.join(', ') : 'Finished; browser pages closed.',
  };
}

async function run(payload) {
  switch (payload.op) {
    case 'open': return await runOpen(payload);
    case 'act': return await runAct(payload);
    case 'read': return await runRead(payload);
    case 'screenshot': return await runScreenshot(payload);
    case 'finish': return await runFinish(payload);
    default: throw new Error('unknown browser operation: ' + String(payload.op));
  }
}

let __final;
try {
  let result;
  try {
    result = await run(__payload);
  } catch (firstError) {
    const firstMessage = String((firstError && firstError.message) || firstError);
    if (__payload.op !== 'act' && /closed|disconnected|No such target|No target with given id/i.test(firstMessage)) {
      state.page = null;
      result = await run(__payload);
    } else {
      throw firstError;
    }
  }
  __final = 'DSH_EGO_RESULT ' + JSON.stringify(result);
} catch (error) {
  const message = String((error && error.message) || error);
  if (/closed|disconnected|No such target|No target with given id/i.test(message)) state.page = null;
  if (/user.{0,12}control|taken over|delegat|ownership/i.test(message)) {
    state.task = null;
    state.page = null;
  }
  __final = 'DSH_EGO_ERROR ' + JSON.stringify({
    message,
    stack: error && error.stack ? String(error.stack).slice(0, 2000) : '',
  });
}

export default __final;
