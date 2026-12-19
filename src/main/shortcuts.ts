import { normalizeShortcut } from '../shortcuts'

type Registry = {
  register(key: string, callback: () => void): boolean
  unregister(key: string): void
}
type Keys = { shortcut: string; instant: boolean; instantShortcut: string }
export class Shortcuts {
  private bindings = new Map<string, () => void>()
  constructor(
    private mac: boolean,
    private registry: Registry,
    private editor: () => void,
    private instant: () => void
  ) {}

  apply(keys: Keys, commit: () => void = () => {}) {
    const editor = normalizeShortcut(keys.shortcut, this.mac)
    const next = new Map([[editor, this.editor]])
    if (keys.instant) {
      const instant = normalizeShortcut(keys.instantShortcut, this.mac)
      if (instant === editor)
        throw Error('Choose different shortcuts for the editor and instant replacement.')
      next.set(instant, this.instant)
    }
    // Acquire new combinations before releasing existing keys. Callbacks look
    // up the action at dispatch time so swapping two shortcuts also works.
    const added: string[] = []
    try {
      for (const key of next.keys()) {
        if (this.bindings.has(key)) continue
        if (!this.registry.register(key, () => this.bindings.get(key)?.()))
          throw Error(key + ' is taken. Choose another shortcut.')
        added.push(key)
      }
      commit()
    } catch (error) {
      for (const key of added) this.registry.unregister(key)
      throw error
    }
    for (const key of this.bindings.keys()) if (!next.has(key)) this.registry.unregister(key)
    this.bindings = next
  }
}
