export function defaultInstantShortcut(mac: boolean) {
  return mac ? 'Command+Option+T' : 'Control+Alt+Shift+E'
}

// Normalize aliases and order so e.g. Alt+Command+T cannot shadow Command+Option+T.
export function normalizeShortcut(value: string, mac: boolean) {
  const invalid = () => Error('Use Command, Control or Alt plus one letter or digit.')
  if (typeof value !== 'string' || value.length > 60) throw invalid()
  const parts = value
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
  const key = parts.pop()
  if (!key || !/^[a-z0-9]$/.test(key)) throw invalid()
  const modifiers = ['Command', 'Control', mac ? 'Option' : 'Alt', 'Shift']
  const selected = new Set(
    parts.map((part) => {
      if (part === 'ctrl') return 'control'
      if (part === 'cmd') return 'command'
      if (part === 'alt' || part === 'option') return mac ? 'option' : 'alt'
      return part
    })
  )
  const ordered = modifiers.filter((mod) => selected.has(mod.toLowerCase()))
  if (ordered.length !== parts.length || !ordered.some((mod) => mod !== 'Shift')) throw invalid()
  return [...ordered, key.toUpperCase()].join('+')
}

export function shortcutLabel(value: string, mac: boolean) {
  if (!mac) return value.replace(/Control\+/gi, 'Ctrl+')
  return value
    .replace(/Command\+/gi, '⌘')
    .replace(/Control\+/gi, '⌃')
    .replace(/(?:Option|Alt)\+/gi, '⌥')
    .replace(/Shift\+/gi, '⇧')
}
