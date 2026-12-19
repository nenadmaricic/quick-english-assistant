import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
const dir = mkdtempSync(join(tmpdir(), 'quick-english-test-'))
const requests = []
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  const send = (value) => res.end(JSON.stringify(value))
  if (req.url === '/api/tags')
    return send({ models: ['small', 'large', 'slow', 'remote:cloud'].map((name) => ({ name })) })
  if (req.url === '/api/show') return send({ model_info: {} })
  if (req.url !== '/api/chat') return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  const job = JSON.parse(body)
  requests.push(job)
  const respond = () =>
    send({
      done: true,
      message: {
        content:
          job.model === 'small' ? 'Can you check the MR by Friday?' : 'Could you review the MR by Friday?',
      },
    })
  if (job.model === 'slow') setTimeout(respond, 900)
  else respond()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let app
const launch = async () => {
  app = await _electron.launch({
    args: ['.'],
    env: { ...process.env, QEA_TEST_DIR: dir, QEA_TEST_PORT: String(server.address().port) },
    timeout: 12000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  page.on('pageerror', (err) => console.error(err.message))
  await page.waitForSelector('#action option', { state: 'attached' })
  return page
}
try {
  const p = await launch()
  const pick = async (name) => {
    await p.click('#model')
    await p.fill('#filter', name)
    await p.press('#filter', 'Enter')
    assert.equal(await p.innerText('#modelName'), name)
  }
  await p.fill('#original', 'Možeš li da proveriš MR do petka?')
  await p.click('#model')
  assert.equal(await p.locator('#choices').getByText('remote:cloud').count(), 0)
  await p.press('#filter', 'Escape')
  await pick('small')
  await p.click('#favorite')
  await p.waitForSelector('#favorite', { state: 'hidden' })
  assert.equal(requests.length, 0)
  await p.click('#run')
  await p.waitForFunction(() => document.querySelector('#draft').value.startsWith('Can you'))
  await p.fill('#draft', 'My edited result')
  await pick('large')
  assert.equal(await p.inputValue('#draft'), 'My edited result')
  await p.click('#run')
  await p.waitForSelector('#previous')
  assert.equal(await p.inputValue('#draft'), 'Could you review the MR by Friday?')
  await p.screenshot({ path: 'out/editor-preview.png' })
  await p.click('#previous')
  assert.equal(await p.inputValue('#draft'), 'My edited result')
  await pick('slow')
  await p.click('#run')
  await p.waitForFunction(() => document.querySelector('#draft').readOnly)
  await pick('small')
  await p.waitForTimeout(1050)
  assert.equal(await p.inputValue('#draft'), 'My edited result')
  assert.equal(await p.isDisabled('#replace'), true)
  // Exercise the shortcut with an existing draft using a synthetic capture.
  // No global shortcut is triggered and no other app is inspected.
  const sent = requests.length
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.send('open', {
      text: 'Da li možemo da pomerimo sastanak?',
      source: 'Microsoft Teams',
      notice: 'Captured via Teams Copy. Review, then copy the result back.',
    })
  })
  await p.waitForSelector('#prior')
  assert.equal(await p.inputValue('#original'), 'Da li možemo da pomerimo sastanak?')
  assert.equal(await p.inputValue('#draft'), '')
  assert.equal(requests.length, sent)
  await p.fill('#draft', 'New Teams draft')
  assert.equal(await p.isDisabled('#replace'), true)
  await p.click('#prior')
  assert.equal(await p.inputValue('#draft'), 'My edited result')
  assert.equal(await p.inputValue('#original'), 'Možeš li da proveriš MR do petka?')
  await p.click('#prior')
  assert.equal(await p.inputValue('#draft'), 'New Teams draft')
  await p.click('#prior')
  await p.click('#restore')
  assert.equal(await p.inputValue('#draft'), await p.inputValue('#original'))
  await p.click('#preferences')
  if (process.platform === 'darwin') {
    const checked = () =>
      p.waitForFunction(() =>
        ['Allowed', 'Not enabled', 'Helper blocked'].includes(
          document.querySelector('#accessStatus').textContent
        )
      )
    await checked()
    await p.click('#checkAccess')
    await checked()
    const access = await p.evaluate(() => window.assistant.macAccess('check'))
    assert.equal(access.app, 'Electron.app')
    assert.equal(typeof access.trusted, 'boolean')
    assert.equal(typeof access.hostTrusted, 'boolean')
    if (!access.trusted && !access.hostTrusted)
      assert.ok((await p.innerText('#accessHelp')).includes(access.pane))
  } else {
    assert.equal(await p.isVisible('#selectionAccess'), false)
  }
  await p.check('#live')
  await p.fill('#delay', '350')
  await p.screenshot({ path: 'out/settings-preview.png' })
  await p.fill('#custom', 'Review = Write a short code review.')
  await p.click('#save')
  await p.waitForSelector('#settings', { state: 'hidden' })
  await app.close()
  const second = await launch()
  assert.equal(await second.innerText('#modelName'), 'small')
  assert.equal(await second.inputValue('#original'), '')
  assert.equal(await second.inputValue('#draft'), '')
  assert.equal(await second.locator('#action option').last().innerText(), 'Review')
  await second.waitForSelector('#liveIndicator')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const combo = mod + '+Shift+Enter'
  const before = requests.length
  await second.fill('#original', 'A')
  await second.fill('#original', 'AB')
  await second.fill('#original', 'ABC')
  await second.waitForTimeout(150)
  assert.equal(requests.length, before)
  await second.waitForFunction(() => document.querySelector('#draft').value.startsWith('Can you'))
  assert.equal(requests.length, before + 1)
  assert.equal(requests.at(-1).messages[1].content, 'ABC')
  assert.equal(await second.evaluate(() => document.activeElement.id), 'original')
  await second.fill('#original', 'Changed')
  await second.press('#original', mod + '+Enter')
  await second.waitForTimeout(550)
  assert.equal(requests.length, before + 2)
  const openDraft = async (text) => {
    await app.evaluate(({ BrowserWindow }, text) => {
      BrowserWindow.getAllWindows()[0].webContents.send('open', {
        text,
        source: 'Microsoft Teams',
        target: 'invalid-test-target',
        review: true,
      })
    }, text)
    await second.waitForFunction((s) => document.querySelector('#original').value === s, text)
  }
  const expired = async () =>
    second.waitForFunction(() => document.querySelector('#status').textContent.includes('expired'))
  await openDraft('Synthetic selection')
  await second.waitForTimeout(400)
  assert.equal(requests.length, before + 2)
  assert.equal(await second.isEditable('#original'), true)
  assert.equal(await second.isEnabled('#replace'), true)
  assert.equal(await second.innerText('#replaceLabel'), 'Run & replace')
  await second.press('#original', combo)
  await expired()
  assert.equal(requests.length, before + 3)
  assert.equal(await second.isDisabled('#replace'), true)
  await openDraft('Možeš li da proveriš MR do petka?')
  await second.press('#original', mod + '+Enter')
  await second.waitForFunction(() => document.querySelector('#draft').value.startsWith('Can you'))
  await second.screenshot({ path: 'out/teams-preview.png' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(390, 260))
  await second.waitForFunction(() => window.innerWidth === 390)
  assert.ok(
    await second.evaluate(() => {
      const root = document.documentElement
      const buttons = [...document.querySelectorAll('footer button')]
      return (
        root.scrollWidth === window.innerWidth &&
        root.scrollHeight === window.innerHeight &&
        buttons.every(
          (b) =>
            b.getBoundingClientRect().bottom <= window.innerHeight &&
            b.getBoundingClientRect().right <= window.innerWidth &&
            b.clientWidth >= b.scrollWidth
        )
      )
    })
  )
  await second.fill('#draft', 'Edited by hand')
  assert.equal(await second.isEnabled('#replace'), true)
  assert.equal(await second.innerText('#replaceLabel'), 'Replace')
  await second.click('#replace')
  await expired()
  assert.equal(requests.length, before + 4)
  await openDraft('Third selection')
  await second.click('#model')
  await second.fill('#filter', 'slow')
  await second.press('#filter', 'Enter')
  await second.press('#original', combo)
  await second.waitForFunction(() => document.querySelector('#draft').readOnly)
  await second.fill('#original', '')
  await second.waitForTimeout(1050)
  assert.equal(await second.inputValue('#draft'), '')
  assert.equal(await second.isDisabled('#replace'), true)
  assert.ok(!(await second.innerText('#status')).includes('expired'))
  assert.ok(!readFileSync(join(dir, 'preferences.json'), 'utf8').includes('petka'))
  assert.equal(requests[1].messages[1].content, 'Možeš li da proveriš MR do petka?')
  if (process.platform === 'darwin') {
    // Exercise the Teams fallback's key sequence against Chromium's editing
    // engine in this hidden test window, with unrelated text on either side.
    const text = 'Здраво 👋\nCan we meet tomorrow?'
    for (const offset of [0, 4, text.length]) {
      await second.evaluate(
        ({ text, offset }) => {
          const box = document.createElement('div')
          box.contentEditable = 'true'
          box.style.whiteSpace = 'pre-wrap'
          box.textContent = text
          document.body.replaceChildren('Earlier message', box, 'Later message')
          box.focus()
          getSelection().collapse(box.firstChild, offset)
        },
        { text, offset }
      )
      const selection = () => second.evaluate(() => getSelection().toString())
      assert.equal(await selection(), '')
      await second.keyboard.press('Shift+ArrowLeft')
      if (!(await selection())) await second.keyboard.press('Shift+ArrowRight')
      assert.equal((await selection()).length, 1)
      await second.keyboard.press('Meta+ArrowUp')
      await second.keyboard.press('Meta+Shift+ArrowDown')
      assert.equal(await selection(), text)
    }
  }
  console.log('Electron smoke passed with synthetic local models. No external requests.')
} finally {
  if (app) await app.close().catch(() => {})
  server.close()
  rmSync(dir, { force: true, recursive: true })
}
