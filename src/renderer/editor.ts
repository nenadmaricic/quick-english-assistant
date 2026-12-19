import { defaultInstantShortcut, normalizeShortcut, shortcutLabel } from '../shortcuts'
import {
  defaultAction,
  profiles,
  type Profile,
  type Api,
  type Capture,
  type Catalog,
  type Model,
  accessHelp,
  customActions,
  labels,
  modelKey,
} from '../shared'
const api = (window as Window & typeof globalThis & { assistant: Api }).assistant
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => $<HTMLInputElement>(id)
const original = $<HTMLTextAreaElement>('original'),
  draft = $<HTMLTextAreaElement>('draft')
const action = $<HTMLSelectElement>('action'),
  picker = $<HTMLDialogElement>('picker'),
  settings = $<HTMLDialogElement>('settings')
document.documentElement.classList.toggle('mac', api.mac)
const profile = $<HTMLSelectElement>('profile')
profile.replaceChildren(...Object.keys(profiles).map((name) => new Option(name, name)))
const modifier = api.mac ? '⌘' : 'Ctrl+'
$('pickerKey').textContent = modifier + 'K'
const combined = api.mac ? '⌘⇧↵' : 'Ctrl+Shift+Enter'
$('runKey').textContent = api.mac ? '⌘↵' : 'Ctrl+Enter'
$('replaceKey').textContent = combined
$('run').title = 'Translate or stop · ' + modifier + 'Enter'
$('selectionAccess').hidden = !api.mac
let cat: Catalog,
  capture: Capture = { text: '', source: '' },
  key = '',
  session = 0,
  active = '',
  signing = false
let debounce: ReturnType<typeof setTimeout> | undefined
let progressTimer: ReturnType<typeof setInterval> | undefined
// Only completed model outputs are reused. Never retain source targets or edited results.
const recentOutputs = new Map<string, string>()
let requestStart = 0,
  firstTextMs: number | undefined
let lastTiming = ''
function elapsed(ms?: number) {
  return ms === undefined ? '—' : Math.round(ms) + ' ms'
}
let received = false
let replaceAfter = ''
let stale = false
let composing = false
function cancelTimer() {
  clearTimeout(debounce)
  debounce = undefined
}
let clearDefault = false,
  cursor = 0,
  list: Model[] = []
type Draft = { text: string; by: string }
let last: Draft | undefined, pending: Draft | undefined
type SessionDraft = { original: string; draft: Draft; last?: Draft; key: string; action: string }
let prior: SessionDraft | undefined
function saveDraft(): SessionDraft | undefined {
  const draft = pending ?? result()
  if (!original.value && !draft.text && !last) return
  return { original: original.value, draft, last, key, action: action.value }
}
function report(message = '', error = false) {
  const target = $(settings.open ? 'feedback' : 'status')
  target.textContent = message
  target.classList.toggle('error', error)
}
function failure(e: unknown) {
  report((e as Error).message.replace(/^Error: /, ''), true)
}
function click(id: string, fn: () => unknown) {
  $(id).onclick = () => Promise.resolve().then(fn).catch(failure)
}
function current() {
  return cat?.models.find((m) => modelKey(m) === key)
}
function result(): Draft {
  return { text: draft.value, by: $('attribution').textContent || '' }
}
function display(value: Draft) {
  draft.value = value.text
  $('attribution').textContent = value.by
}
function readyToReplace() {
  return !stale && !active && !!draft.value.trim()
}
function showProgress(running: boolean) {
  $('progress').hidden = !running
  if (!running) {
    clearInterval(progressTimer)
    progressTimer = undefined
  } else if (progressTimer === undefined) {
    const start = performance.now()
    const tick = () => {
      $('elapsed').textContent = Math.floor((performance.now() - start) / 1000) + 's'
    }
    tick()
    progressTimer = setInterval(tick, 1000)
  }
}
function update() {
  const model = current(),
    running = !!active
  showProgress(running)
  $('liveIndicator').hidden = !cat?.settings.live
  $('liveIndicator').title = 'Translate as you type · ' + cat?.settings.delay + ' ms'
  $('draft').classList.toggle('stale', stale && !running)
  $('draft').setAttribute('aria-busy', String(running))
  const translate = action.value === 'Translate to English'
  $('modelName').textContent = model ? model.label : key ? 'Model unavailable' : 'Choose model'
  $('destination').textContent = model
    ? {
        chatgpt: 'Using ChatGPT plan · ' + cat.account,
        claude: 'Claude Code · signed-in plan',
        ollama: 'Ollama · localhost',
        openai: 'OpenAI API · separate billing',
        groq: 'Groq API · API key',
      }[model.provider]
    : ''
  $('destination').title = $('destination').textContent
  if (api.mac && model) $('destination').textContent = labels[model.provider]
  $('usage').hidden = model?.provider !== 'chatgpt'
  $('setup').hidden = !!model || !cat
  $('favorite').hidden = !model || cat.settings.defaultKey === key
  $('favorite').title = 'Make default · Remember this model across launches'
  $('count').textContent = original.value.length.toLocaleString() + ' / 20,000'
  $('resultTitle').textContent = translate ? 'English' : 'Result'
  draft.placeholder = translate
    ? 'Your translation will appear here.'
    : 'Your edited message will appear here.'
  draft.readOnly = running
  $('run').querySelector('span')!.textContent = running
    ? 'Stop'
    : capture.choice && readyToReplace()
      ? 'Retry'
      : translate
        ? 'Translate'
        : 'Run'
  $('run').disabled = !running && !original.value.trim()
  $('replaceLabel').textContent = capture.target && !readyToReplace() ? 'Run & replace' : 'Replace'
  $('replace').classList.toggle('preferred', !!capture.target && readyToReplace())
  $('replace').disabled = running || !capture.target || (!readyToReplace() && !original.value.trim())
  $('replace').title = capture.target
    ? combined + ' · Translate if needed and replace as plain text. Formatting may change.'
    : 'Use the global shortcut with a supported text selection.'
  $('copy').disabled = running || !draft.value.trim()
  $('restore').disabled = !original.value
  $('previous').hidden = running || !last
  $('prior').hidden = running || !prior
}
function stop() {
  cancelTimer()
  replaceAfter = ''
  if (!active) return
  active = ''
  void api.stop().catch(failure)
  if (pending) display(pending)
  pending = undefined
  update()
  report('Stopped. Draft preserved.')
}
let explicitAction = false
function detectAction() {
  if (!explicitAction && cat) action.value = defaultAction(original.value, cat.settings.detect)
}
function syncCatalog(value: Catalog) {
  cat = value
  const old = action.value
  action.replaceChildren(
    ...Object.keys(customActions(cat.settings.custom)).map((label) => new Option(label, label))
  )
  if ([...action.options].some((o) => o.value === old)) action.value = old
  detectAction()
  $('shortcut').textContent = shortcutLabel(cat.settings.shortcut, api.mac)
  update()
}
async function refresh(force = false) {
  recentOutputs.clear()
  const value = await api.catalog(force)
  syncCatalog(value)
  if (picker.open) choices()
  if (settings.open) connections()
}
async function replace() {
  if (!capture.target || !readyToReplace()) return
  cancelTimer()
  const id = capture.target
  capture.target = undefined
  update()
  await api.replace(id, draft.value)
}
async function run(combine = false, background = false, checkId?: number) {
  cancelTimer()
  if (combine) {
    if (!capture.target) return report('Open a draft with the global shortcut to replace it.', true)
    if (active) {
      replaceAfter = active
      report('Will replace when ready. Esc cancels.')
      return
    }
    if (readyToReplace()) return replace()
  }
  if (active) {
    stop()
    return
  }
  const model = current()
  if (!model) {
    showPicker()
    return
  }
  if (!original.value.trim()) return
  const cacheKey = JSON.stringify([
    key,
    action.value,
    cat.settings.dictionary,
    cat.settings.profile,
    customActions(cat.settings.custom)[action.value],
    original.value,
  ])
  const reused = background ? recentOutputs.get(cacheKey) : undefined
  requestStart = performance.now()
  firstTextMs = undefined
  const id = (active = crypto.randomUUID())
  replaceAfter = combine ? id : ''
  pending = result()
  received = false
  if (!background) display({ text: '', by: model.label })
  update()
  report(
    combine
      ? 'Will replace when ready. Esc cancels.'
      : action.value === 'Translate to English'
        ? 'Translating…'
        : 'Editing…'
  )
  try {
    const response =
      reused ?? (await api.run({ id, checkId, action: action.value, text: original.value, key }))
    if (active !== id) return
    const total = performance.now() - requestStart
    lastTiming = reused
      ? 'Reused a result from this editor session.'
      : 'First text ' + elapsed(firstTextMs ?? total) + ' · Total translation ' + elapsed(total)
    if (!reused) {
      recentOutputs.set(cacheKey, response)
      if (recentOutputs.size > 8) recentOutputs.delete(recentOutputs.keys().next().value!)
    }
    if (pending?.text) last = pending
    stale = false
    display({ text: response, by: model.label })
    report(
      !capture.target && capture.source && capture.source !== 'Manual input'
        ? 'No active target. Copy to paste manually.'
        : reused
          ? 'Reused previous translation.'
          : ''
    )
    if (!background && !picker.open) draft.focus()
    cat.settings.recent = [key, ...cat.settings.recent.filter((k) => k !== key)].slice(0, 4)
  } catch (e) {
    if (active !== id) return
    replaceAfter = ''
    if (pending) display(pending)
    failure(e)
    return
  } finally {
    if (active === id) {
      active = ''
      pending = undefined
      update()
    }
  }
  if (replaceAfter === id) {
    replaceAfter = ''
    await replace()
  }
}
api.onChunk((id, delta) => {
  if (active !== id) return
  if (delta.trim()) firstTextMs ??= performance.now() - requestStart
  if (!received) display({ text: '', by: current()?.label ?? '' })
  received = true
  draft.value += delta
})
api.onSettings(() => {
  if (!settings.open) showSettings()
})
api.onShortcut(() => {
  if (settings.open) report('Close Settings before capturing a new selection.')
  return !settings.open
})
function focusOriginal() {
  if (settings.open || picker.open) return
  const end = original.value.length
  original.focus()
  original.setSelectionRange(end, end)
  original.scrollTop = original.scrollHeight
}
api.onFocusOriginal(focusOriginal)
api.onCapturing(() => {
  cancelTimer()
  ++session
  $('capturing').hidden = false
  picker.close()
})
api.onOpen(async (data) => {
  $('capturing').hidden = true
  lastTiming = ''
  if (!data.source) recentOutputs.clear()
  cancelTimer()
  replaceAfter = ''
  stale = composing = false
  const n = ++session
  prior = data.source ? (saveDraft() ?? prior) : undefined
  active = ''
  pending = last = undefined
  key = data.choice?.key ?? cat?.settings.defaultKey ?? ''
  picker.close()
  settings.close()
  capture = data
  original.value = data.text
  // Textareas normalize Windows line endings. Compare against what was loaded.
  const capturedText = original.value
  if (data.source && !data.settings) focusOriginal()
  display({ text: data.recoveredResult ?? '', by: '' })
  const failed = data.captureMs !== undefined && !capturedText.trim()
  $('source').textContent = failed
    ? 'No text captured'
    : api.mac && data.source === 'Manual input'
      ? ''
      : data.source
  report(data.notice || '', failed)
  explicitAction = !!data.choice
  action.selectedIndex = 0
  update()
  if (!data.source) return
  if (!cat) $('modelName').textContent = 'Loading models…'
  try {
    const next = await api.catalog(false, !data.choice && !data.settings)
    if (session !== n || capture !== data) return
    key = data.choice?.key ?? next.settings.defaultKey
    syncCatalog(next)
    if (next.partial) {
      void api
        .catalog()
        .then((full) => {
          if (cat !== next || session !== n) return
          syncCatalog(full)
          if (picker.open) choices()
          if (settings.open) connections()
        })
        .catch(failure)
    }
    if (data.choice) {
      action.value = data.choice.action
      if (!action.value) {
        action.selectedIndex = 0
        update()
        return report('This action changed. Select it again.', true)
      }
      update()
      if (!current()) return report('Model unavailable. Choose a model to continue.', true)
    }
    if (key && !current() && !data.notice) report('Saved model unavailable. Refresh or choose another.', true)
    if (data.settings) showSettings()
    else if (
      !data.recoveredResult &&
      (data.choice || next.settings.auto) &&
      current() &&
      capturedText.trim() &&
      original.value === capturedText &&
      (data.choice || !explicitAction) &&
      !draft.value &&
      !settings.open &&
      !picker.open &&
      !active &&
      !debounce
    )
      await run(false, true, data.checkId)
  } catch (e) {
    failure(e)
  }
})
click('prior', () => {
  if (!prior || active) return
  cancelTimer()
  stale = false
  const saved = prior
  prior = saveDraft()
  // A different capture invalidates the old native target, even for identical text.
  capture = { text: saved.original, source: 'Saved draft' }
  $('source').textContent = capture.source
  original.value = saved.original
  original.readOnly = false
  key = saved.key
  explicitAction = true
  action.value = saved.action
  if (!action.value) action.selectedIndex = 0
  last = saved.last
  display(saved.draft)
  report('Draft restored. Use Copy to paste it manually.')
  update()
  focusOriginal()
})
function select(model: Model) {
  if (modelKey(model) !== key) {
    stop()
    stale = !!draft.value
    key = modelKey(model)
    report('')
  }
  picker.close()
  update()
}
function highlight() {
  const rows = $('choices').querySelectorAll('button:not(.issue)')
  rows.forEach((row, i) => row.classList.toggle('active', i === cursor))
  rows[cursor]?.scrollIntoView({ block: 'nearest' })
}
function choices() {
  list = []
  cursor = 0
  const root = $('choices'),
    filter = input('filter').value.toLowerCase().trim()
  root.replaceChildren()
  const items = cat.models.filter((m) =>
    [m.id, m.label, labels[m.provider]].join(' ').toLowerCase().includes(filter)
  )
  function group(name: string, models: Model[], issue?: string) {
    if (!models.length && (!issue || filter)) return
    const heading = document.createElement('h3')
    heading.textContent = name
    root.append(heading)
    for (const m of models) {
      const i = list.push(m) - 1
      const button = document.createElement('button')
      const hint = document.createElement('small')
      const k = modelKey(m)
      button.textContent = m.label
      hint.textContent = [
        name === 'Recent' ? labels[m.provider] : '',
        k === cat.settings.defaultKey ? 'Default' : '',
        k === key ? '✓' : '',
      ]
        .filter(Boolean)
        .join(' · ')
      button.append(hint)
      button.onclick = () => select(m)
      button.onmousemove = () => {
        if (cursor !== i) {
          cursor = i
          highlight()
        }
      }
      root.append(button)
    }
    if (!models.length && issue) {
      const button = document.createElement('button')
      button.textContent = issue
      button.className = 'issue'
      button.onclick = showSettings
      root.append(button)
    }
  }
  group(
    'Recent',
    cat.settings.recent.flatMap((k) => items.filter((m) => modelKey(m) === k))
  )
  for (const [id, name] of Object.entries(labels))
    group(
      name,
      items.filter((m) => m.provider === id),
      cat.issues[id as Model['provider']]
    )
  if (!root.childElementCount) root.textContent = 'No matching models. Try a different search.'
  highlight()
}
function showPicker() {
  cancelTimer()
  replaceAfter = ''
  if (!cat) return
  input('filter').value = ''
  picker.showModal()
  choices()
  input('filter').focus()
}
input('filter').oninput = choices
input('filter').onkeydown = (e) => {
  if (!list.length) return
  if (e.key === 'Enter') {
    e.preventDefault()
    select(list[cursor])
  }
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault()
    cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
    highlight()
  }
}
click('model', showPicker)
click('refresh', async () => {
  $('refresh').disabled = true
  try {
    await refresh(true)
  } finally {
    $('refresh').disabled = false
  }
})
click('favorite', async () => {
  await api.save({ ...cat.settings, defaultKey: key, auto: false })
  await refresh()
  report('Default saved. Enable automatic translation in Settings.')
})
function connections() {
  $('account').textContent = cat.account
  $('login').textContent = signing ? 'Cancel sign-in' : cat.connected ? 'Reconnect' : 'Continue with ChatGPT'
  $('logout').hidden = !cat.connected || signing
  $('newAccount').hidden = !cat.account || cat.connected || signing
  $('local').textContent = cat.issues.ollama || 'Available on this device.'
  const keys = $('keys')
  keys.replaceChildren()
  for (const id of ['openai', 'groq'] as const) {
    const row = document.createElement('div'),
      field = document.createElement('input')
    const save = document.createElement('button'),
      remove = document.createElement('button')
    row.className = 'row'
    field.type = 'password'
    field.autocomplete = 'off'
    field.placeholder = labels[id] + (cat.keys.includes(id) ? ' · saved' : ' key')
    save.textContent = 'Save key'
    remove.textContent = 'Remove'
    remove.hidden = !cat.keys.includes(id)
    async function write(value: string) {
      const message = await api.connect(id, value)
      field.value = ''
      await refresh(true)
      report(message)
    }
    save.onclick = () => {
      if (field.value.trim()) void write(field.value.trim()).catch(failure)
    }
    remove.onclick = () => void write('').catch(failure)
    row.append(field, save, remove)
    keys.append(row)
  }
}
async function updateStatus(op: Parameters<Api['updates']>[0]) {
  const token = input('githubToken')
  const value = op === 'enable' ? token.value.trim() : undefined
  token.value = ''
  if (op === 'enable' || op === 'check') $('updateStatus').textContent = 'Checking GitHub…'
  try {
    const state = await api.updates(op, value)
    $('updateStatus').textContent = state.message
    $('checkUpdates').hidden = $('disableUpdates').hidden = !state.enabled
    token.hidden = $('enableUpdates').hidden = state.enabled
  } catch (error) {
    $('updateStatus').textContent = 'Could not update settings.'
    failure(error)
  }
}
click('enableUpdates', () => updateStatus('enable'))
click('disableUpdates', () => updateStatus('disable'))
click('checkUpdates', () => updateStatus('check'))
click('releases', () => updateStatus('releases'))
const instantButton = $('instantKey')
let instantShortcut = defaultInstantShortcut(api.mac)
let recording = false
function showInstantKey(value = instantShortcut) {
  recording = false
  instantShortcut = value
  instantButton.textContent = shortcutLabel(value, api.mac)
  $('resetInstant').disabled = value === defaultInstantShortcut(api.mac)
}
instantButton.onclick = () => {
  if (recording) return showInstantKey()
  instantButton.focus()
  recording = true
  instantButton.textContent = 'Press shortcut…'
  report('Press modifiers and a letter or digit. Esc cancels.')
}
instantButton.onblur = () => {
  if (recording) {
    showInstantKey()
    report()
  }
}
instantButton.onkeydown = (event) => {
  if (!recording || event.key === 'Tab') return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
    showInstantKey()
    report()
    return
  }
  if (event.repeat || ['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return
  // Option on macOS may produce a symbol instead of the underlying letter.
  const key = event.code.match(/^(?:Key([A-Z])|Digit([0-9]))$/)
  const parts = [
    event.metaKey && 'Command',
    event.ctrlKey && 'Control',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    key?.[1] || key?.[2],
  ].filter(Boolean)
  try {
    const next = normalizeShortcut(parts.join('+'), api.mac)
    if (next === normalizeShortcut(input('hotkey').value, api.mac))
      throw Error('Choose a different shortcut from the editor.')
    showInstantKey(next)
    report('Save settings to apply the shortcut.')
  } catch (error) {
    failure(error)
  }
}
click('resetInstant', () => {
  showInstantKey(defaultInstantShortcut(api.mac))
  report('Save settings to apply the shortcut.')
})
function showSettings() {
  if (!cat) return
  stop()
  picker.close()
  settings.showModal()
  void updateStatus('status')
  $('timings').textContent =
    [
      capture.visibleMs !== undefined
        ? 'Show editor ' + elapsed(capture.visibleMs) + ' · Capture ' + elapsed(capture.captureMs)
        : '',
      lastTiming,
    ]
      .filter(Boolean)
      .join(' · ') || 'No measurements yet.'
  if (api.mac) void checkAccess('check').catch(failure)
  clearDefault = false
  report()
  const s = cat.settings
  input('dictionary').value = s.dictionary
  profile.value = s.profile
  input('hotkey').value = s.shortcut
  input('custom').value = s.custom
  input('claude').checked = s.claude
  input('alias').value = s.alias
  showInstantKey(s.instantShortcut)
  input('detect').checked = s.detect
  input('instant').checked = s.instant
  input('auto').checked = s.auto
  input('floating').checked = s.floating
  input('live').checked = s.live
  input('delay').value = String(s.delay)
  const def = cat.models.find((m) => modelKey(m) === s.defaultKey)
  $('defaultName').textContent = def
    ? 'Default · ' + labels[def.provider] + ' / ' + def.label
    : s.defaultKey
      ? 'Default unavailable'
      : 'Choose a model in the editor to set a default.'
  $('unset').hidden = !s.defaultKey
  input('instant').disabled = !def
  input('auto').disabled = !def
  connections()
  settings.querySelector('.scroll')!.scrollTop = 0
}
click('unset', () => {
  clearDefault = true
  input('instant').checked = false
  input('instant').disabled = true
  input('auto').checked = false
  input('auto').disabled = true
  $('defaultName').textContent = 'No saved default'
})
async function login(op: 'login' | 'new' | 'logout') {
  if (signing) {
    await api.connect('cancelLogin')
    return
  }
  signing = true
  connections()
  report(op === 'logout' ? 'Signing out…' : 'Continue in your browser…')
  try {
    const result = await api.connect(op)
    await refresh(true)
    report(result)
  } finally {
    signing = false
    connections()
  }
}
click('login', () => login('login'))
click('newAccount', () => login('new'))
click('logout', () => login('logout'))
click('usage', () => api.connect('usage'))
click('usageSettings', () => api.connect('usage'))
async function checkAccess(action: 'open' | 'check' | 'reveal') {
  const status = $('accessStatus')
  status.textContent = 'Checking…'
  try {
    const info = await api.macAccess(action)
    status.textContent = info.trusted ? 'Allowed' : info.hostTrusted ? 'Helper blocked' : 'Not enabled'
    $('accessHelp').textContent = accessHelp(info)
  } catch (error) {
    status.textContent = 'Could not verify'
    throw error
  }
}
click('access', () => checkAccess('open'))
click('reveal', () => checkAccess('reveal'))
click('checkAccess', () => checkAccess('check'))
window.addEventListener('focus', () => {
  if (api.mac && settings.open) void checkAccess('check').catch(failure)
})
click('preferences', showSettings)
click('setup', showSettings)
click('configure', showSettings)
settings.onclose = () => {
  input('githubToken').value = ''
  $('keys').replaceChildren()
  if (signing) void api.connect('cancelLogin')
}
click('dismiss', () => settings.close())
click('save', async () => {
  if (signing) return
  const s = cat.settings
  if (!input('delay').reportValidity() || !input('delay').value)
    return report('Choose a delay between 300 and 5,000 ms.', true)
  if (
    (input('detect').checked !== s.detect ||
      input('dictionary').value !== s.dictionary ||
      profile.value !== s.profile ||
      input('custom').value !== s.custom) &&
    draft.value
  )
    stale = true
  await api.save({
    ...s,
    dictionary: input('dictionary').value,
    profile: profile.value as Profile,
    shortcut: input('hotkey').value.trim(),
    custom: input('custom').value,
    defaultKey: clearDefault ? '' : s.defaultKey,
    detect: input('detect').checked,
    instantShortcut,
    instant: input('instant').checked,
    auto: input('auto').checked,
    floating: input('floating').checked,
    live: input('live').checked,
    delay: input('delay').valueAsNumber,
    claude: input('claude').checked,
    alias: input('alias').value.trim(),
  })
  await refresh()
  settings.close()
  report('Settings saved.')
})
click('run', run)
click('liveIndicator', showSettings)
click('close', () => {
  stop()
  return api.close()
})
click('restore', () => {
  stop()
  stale = false
  if (draft.value) last = result()
  display({ text: original.value, by: 'Original' })
  report('Original restored in editor.')
  update()
})
click('previous', () => {
  if (!last) return
  cancelTimer()
  stale = false
  const swap = result()
  display(last)
  last = swap
  update()
  report()
})
click('copy', async () => {
  await api.copy(draft.value)
  report('Copied.')
})
click('replace', () => run(true))
function changed() {
  detectAction()
  if (capture.captureMs !== undefined && !capture.text) $('source').textContent = 'Manual input'
  stop()
  stale = !!draft.value
  report(stale ? 'Original changed. Translate again.' : '')
  update()
  if (
    composing ||
    !cat?.settings.live ||
    !current() ||
    !original.value.trim() ||
    picker.open ||
    settings.open
  )
    return
  debounce = setTimeout(() => {
    debounce = undefined
    void run(false, true).catch(failure)
  }, cat.settings.delay)
}
original.addEventListener('compositionstart', () => {
  composing = true
  stop()
})
original.addEventListener('compositionend', () => {
  composing = false
  changed()
})
original.oninput = changed
draft.oninput = () => {
  cancelTimer()
  stale = false
  report()
  update()
}
action.onchange = () => {
  explicitAction = true
  stop()
  stale = !!draft.value
  update()
}
window.addEventListener('blur', () => {
  cancelTimer()
  if (replaceAfter) {
    replaceAfter = ''
    report('Replacement cancelled. Review the result here.')
  }
})
window.addEventListener('keydown', (e) => {
  if (settings.open || picker.open || e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    stop()
    void api.close()
  } else if (api.mac ? e.metaKey : e.ctrlKey) {
    if (e.key.toLowerCase() === 'k') {
      e.preventDefault()
      showPicker()
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) void run(e.shiftKey).catch(failure)
    }
  }
})
for (const d of [settings, picker])
  d.addEventListener('click', (e) => {
    if (e.target !== d) return
    const r = d.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close()
  })
