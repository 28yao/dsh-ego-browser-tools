import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { apply } from '../index.js'

const agentId = `dsh-ego-plugin-test-${Date.now()}`
const exec = { agent: { id: agentId }, signal: AbortSignal.timeout(120000) }

const html = `<!doctype html><html><head><title>DSH ego test page</title></head><body>
<h1>DSH ego test page</h1>
<label>Name <input id="name" name="name" placeholder="Your name"></label>
<label>City <select id="city" name="city"><option value="bj">Beijing</option><option value="sh">Shanghai</option></select></label>
<button id="go" type="button">Submit form</button>
<p id="out">nothing yet</p>
<script>document.getElementById('go').addEventListener('click', () => { document.getElementById('out').textContent = 'submitted ' + document.getElementById('name').value + ' ' + document.getElementById('city').value; });</script>
</body></html>`
const url = 'data:text/html;charset=utf-8,' + encodeURIComponent(html)

function registerTools() {
  const tools = new Map()
  const ctx = { tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } } }
  apply(ctx, {})
  return tools
}

test('ego browser plugin end-to-end', async () => {
  const tools = registerTools()
  assert.deepEqual([...tools.keys()].sort(), ['browser_act', 'browser_finish', 'browser_open', 'browser_read', 'browser_screenshot'])
  try {
    const opened = await tools.get('browser_open').execute({ url }, exec)
    assert.equal(opened.ok, true)
    assert.match(opened.text, /elements \(/)
    assert.match(opened.text, /Submit form/)

    const acted = await tools.get('browser_act').execute({
      steps: [
        { op: 'fill', selector: '#name', value: 'Ada Lovelace' },
        { op: 'select', selector: '#city', value: 'sh' },
        { op: 'click', selector: '#go' },
        { op: 'wait', text: 'submitted Ada Lovelace sh', timeoutMs: 4000 },
        { op: 'eval', js: "document.getElementById('out').textContent" },
      ],
    }, exec)
    assert.equal(acted.ok, true)
    assert.match(acted.text, /ok \(5 steps\)/)
    assert.match(acted.text, /submitted Ada Lovelace sh/)

    const text = await tools.get('browser_read').execute({ mode: 'text', maxChars: 500 }, exec)
    assert.equal(text.ok, true)
    assert.match(text.text, /submitted Ada Lovelace sh/)

    const changed = await tools.get('browser_read').execute({ mode: 'interactive', changed: true }, exec)
    assert.equal(changed.ok, true)
    assert.match(changed.text, /elements:/)

    const shotPath = join(tmpdir(), `dsh-ego-test-${Date.now()}.png`)
    const shot = await tools.get('browser_screenshot').execute({ path: shotPath }, exec)
    assert.equal(shot.ok, true)
    assert.ok(existsSync(shot.path), 'screenshot file should exist')
    assert.ok(statSync(shot.path).size > 0)
    rmSync(shot.path, { force: true })
  } finally {
    await tools.get('browser_finish').execute({}, exec)
  }
})
