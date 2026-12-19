import type { BarChoice, BarMenu, BarState } from '../shared'
const api = (
  window as typeof window & {
    quickBar: {
      mac: boolean
      send: (name: string, choice?: BarChoice) => void
      listen: (cb: (state: BarState) => void) => void
    }
  }
).quickBar
document.documentElement.classList.toggle('mac', api.mac)
const $ = (id: string) => document.getElementById(id)!
const main = document.querySelector('main')!
const icons = ($('icons') as HTMLTemplateElement).content.querySelectorAll('svg')
let menu: BarMenu,
  selected = ''
function row(text: string, click: () => void, icon?: number, primary = false) {
  const button = document.createElement('button')
  const label = document.createElement('span')
  button.title = label.textContent = text
  if (icon !== undefined) button.append(icons[icon].cloneNode(true))
  button.classList.toggle('primary', primary)
  button.append(label)
  button.onclick = click
  $('list').append(button)
}
function render(models = false) {
  $('list').replaceChildren()
  $('heading').textContent = models ? 'Choose model' : 'Quick English'
  $('back').hidden = !models
  $('models').hidden = models
  const model = menu.models.find((m) => m.key === selected)
  const name = model ? model.provider + ' · ' + model.label : 'Choose model'
  $('models').title = $('model').textContent = name
  if (models) {
    for (const m of menu.models)
      row(
        m.provider + ' · ' + m.label,
        () => {
          selected = m.key
          render()
        },
        selected === m.key ? 6 : undefined,
        selected === m.key
      )
    if (!menu.models.length) row('Connect a provider', () => api.send('settings'), 5)
  } else {
    menu.actions.forEach((action, index) =>
      row(
        action,
        () => {
          if (!model) return render(true)
          api.send('choose', { action, key: model.key })
        },
        Math.min(index, 5),
        index === 0
      )
    )
  }
  $('list').scrollTop = 0
}
$('spark').onclick = () => api.send('expand')
$('back').onclick = () => render()
$('settings').onclick = () => api.send('settings')
$('dismiss').onclick = () => api.send('dismiss')
$('models').onclick = () => render(true)
document.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  api.send(main.hidden ? 'dismiss' : 'collapse')
})
document.addEventListener('mousedown', (e) => e.preventDefault())
let timer: ReturnType<typeof setInterval> | undefined
api.listen((value) => {
  main.hidden = !value || typeof value === 'string'
  $('spark').hidden = value !== null
  $('instant').hidden = typeof value !== 'string'
  const done = value === 'No changes'
  document.querySelector<HTMLElement>('.spinner')!.hidden = done
  if (done) {
    clearInterval(timer)
    timer = undefined
    $('elapsed').textContent = ''
    $('phase').textContent = '✓ No changes'
    return
  }
  if (typeof value === 'string') {
    $('phase').textContent = value + '…'
    if (timer === undefined) {
      const start = performance.now()
      $('elapsed').textContent = ''
      timer = setInterval(() => {
        $('elapsed').textContent = Math.floor((performance.now() - start) / 1000) + 's'
      }, 1000)
    }
    return
  }
  clearInterval(timer)
  timer = undefined
  if (!value) return
  menu = value
  selected = value.key
  render()
})
