import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Shortcuts } from '../src/main/shortcuts'
import { defaultInstantShortcut, normalizeShortcut, shortcutLabel } from '../src/shortcuts'

test('instant defaults and key labels follow the platform', () => {
  assert.equal(defaultInstantShortcut(true), 'Command+Option+T')
  assert.equal(shortcutLabel(defaultInstantShortcut(true), true), '⌘⌥T')
  assert.equal(shortcutLabel(defaultInstantShortcut(false), false), 'Ctrl+Alt+Shift+E')
  assert.equal(normalizeShortcut('Alt+cmd+t', true), 'Command+Option+T')
  assert.equal(shortcutLabel(normalizeShortcut('ctrl+Alt+t', true), true), '⌃⌥T')
  for (const key of ['Shift+T', 'T', 'Alt+Option+E', 'Control+Ctrl+E', 'Alt+Enter', 'Ctrl++E'])
    assert.throws(() => normalizeShortcut(key, true))
})

test('registration is atomic across key changes, persistence failures and swapping actions', () => {
  const active = new Map<string, () => void>()
  const calls: string[] = []
  const shortcuts = new Shortcuts(
    true,
    {
      register(key, fn) {
        if (active.has(key) || key === 'Control+X') return false
        active.set(key, fn)
        return true
      },
      unregister(key) {
        active.delete(key)
      },
    },
    () => calls.push('editor'),
    () => calls.push('instant')
  )
  const keys = { shortcut: 'Command+Option+E', instant: true, instantShortcut: 'Command+Option+T' }
  shortcuts.apply(keys)
  assert.throws(() => shortcuts.apply({ ...keys, instantShortcut: 'Alt+Command+E' }), /different shortcuts/)
  assert.throws(
    () => shortcuts.apply({ ...keys, shortcut: 'Control+E', instantShortcut: 'Control+X' }),
    /taken/
  )
  assert.throws(
    () =>
      shortcuts.apply({ ...keys, instantShortcut: 'Control+T' }, () => {
        throw Error('disk')
      }),
    /disk/
  )
  assert.deepEqual([...active.keys()], [keys.shortcut, keys.instantShortcut])
  active.get(keys.instantShortcut)!()
  shortcuts.apply({ ...keys, shortcut: keys.instantShortcut, instantShortcut: keys.shortcut })
  active.get(keys.instantShortcut)!()
  active.get(keys.shortcut)!()
  assert.deepEqual(calls, ['instant', 'editor', 'instant'])
  shortcuts.apply({ ...keys, instant: false })
  assert.deepEqual([...active.keys()], [keys.shortcut])
})
