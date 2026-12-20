import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../index.js'

function createCtx() {
  const tools = []
  const sections = []
  let effects = 0
  const systemPrompt = {
    section(section) {
      sections.push(section)
      return () => {}
    },
  }
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {}
      },
    },
    get(name) {
      return name === 'systemPrompt' ? systemPrompt : undefined
    },
    effect(fn) {
      effects += 1
      return fn()
    },
  }
  return { ctx, tools, sections, get effects() { return effects } }
}

test('registers all tools plus cross-version prompt guidance', () => {
  const state = createCtx()
  const { ctx, tools, sections } = state
  apply(ctx, {})
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'browser_act',
    'browser_finish',
    'browser_open',
    'browser_read',
    'browser_screenshot',
  ])
  for (const tool of tools) {
    // The 0.3-only `guidance` field must not be required for the prompt section.
    assert.equal('guidance' in tool, false)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
  }
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'dsh-ego-browser-tools')
  assert.equal(sections[0].order, 3000)
  assert.equal(sections[0].interpolate, false)
  assert.match(sections[0].text, /browser_act/)
  assert.equal(state.effects, 6)
})

test('works on a minimal host without systemPrompt or ctx.effect', () => {
  const tools = []
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool)
        return () => {}
      },
    },
  }
  assert.doesNotThrow(() => apply(ctx, {}))
  assert.equal(tools.length, 5)
})
