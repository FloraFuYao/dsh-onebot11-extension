/**
 * The registry is the whole extension story: if switches and registration are
 * not trustworthy, "turn that feature off" means nothing.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { defineFeature, listFeatures, resolveSwitches } from '../src/features/registry.js'

test('a feature must have an id and a title, and ids are unique', () => {
  assert.throws(() => defineFeature({ title: 'x' }), /requires an id/)
  assert.throws(() => defineFeature({ id: 'no-title' }), /requires a title/)

  defineFeature({ id: 'dup', title: 'Dup', description: '' })
  // Re-registering the same id is how a bundle reload publishes edited code, so
  // the newest definition wins and the card keeps its position.
  defineFeature({ id: 'dup', title: 'Dup again', description: 'edited' })
  const entry = listFeatures().find((feature) => feature.id === 'dup')
  assert.equal(entry.title, 'Dup again')
  assert.equal(listFeatures().filter((feature) => feature.id === 'dup').length, 1)
})

test('switches follow explicit values, then each feature default', () => {
  defineFeature({ id: 'on-by-default', title: 'A', defaultEnabled: true })
  defineFeature({ id: 'off-by-default', title: 'B' })

  const { enabled, disabled, unknown } = resolveSwitches({
    'on-by-default': false,
    'off-by-default': { enabled: true },
    'not-a-feature': true,
  })

  assert.deepEqual(enabled.sort(), ['off-by-default'])
  assert.ok(disabled.includes('on-by-default'), 'an explicit false must disable a default-on feature')
  assert.deepEqual(unknown, ['not-a-feature'])
})

test('a bare boolean is accepted as the switch form', () => {
  defineFeature({ id: 'bare', title: 'Bare', defaultEnabled: false })
  assert.ok(resolveSwitches({ bare: true }).enabled.includes('bare'))
  assert.ok(resolveSwitches({ bare: false }).disabled.includes('bare'))
})

test('the catalogue describes what a feature can do', () => {
  defineFeature({
    id: 'catalogue',
    title: 'Catalogue',
    description: 'has tools and events',
    tools: () => [],
    onEvent: () => undefined,
  })
  const entry = listFeatures().find((feature) => feature.id === 'catalogue')
  assert.equal(entry.hasTools, true)
  assert.equal(entry.hasEvents, true)
  assert.equal(entry.defaultEnabled, false)
})
