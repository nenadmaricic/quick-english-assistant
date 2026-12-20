import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
const dir = mkdtempSync(join(tmpdir(), 'quick-english-test-'))
const requests = []
let releaseSlow, holdInstant
async function checkCaret(page) {
  assert.ok(
    await page
      .locator('#original')
      .evaluate(
        (field) =>
          document.activeElement === field &&
          field.selectionStart === field.value.length &&
          field.selectionEnd === field.value.length
      )
  )
}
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
  assert.equal(job.stream, true)
  requests.push(job)
  const respond = () =>
    send({
      done: true,
      message: {
        content:
          job.model === 'small' ? 'Can you check the MR by Friday?' : 'Could you review the MR by Friday?',
      },
    })
  if (holdInstant) {
    holdInstant(respond)
    holdInstant = undefined
  } else if (job.model === 'slow') {
    res.write(JSON.stringify({ done: false, message: { content: 'Partial text' } }) + '\n')
    releaseSlow = respond
  } else respond()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let app
const launch = async (withBar = false) => {
  app = await _electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QEA_TEST_BAR: withBar ? '1' : '0',
      QEA_TEST_DIR: dir,
      QEA_TEST_PORT: String(server.address().port),
    },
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
  await checkCaret(p)
  const pick = async (name) => {
    await p.click('#model')
    await p.fill('#filter', name)
    await p.press('#filter', 'Enter')
    assert.equal(await p.innerText('#modelName'), name)
  }
  await p.fill('#original', 'Could you review this?')
  assert.equal(await p.inputValue('#action'), 'Fix English')
  await p.fill('#original', 'Možeš li da proveriš MR do petka?')
  assert.equal(await p.inputValue('#action'), 'Translate to English')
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
  await p.waitForSelector('#progress')
  await p.waitForFunction(() => document.querySelector('#draft').value === 'Partial text')
  assert.ok(await p.isDisabled('#copy'))
  assert.ok(await p.isDisabled('#replace'))
  await p.waitForFunction(
    () => /^[1-9]\d*s$/.test(document.querySelector('#elapsed').textContent),
    undefined,
    { polling: 100, timeout: 10000 }
  )
  await p.screenshot({ path: 'out/progress-preview.png' })
  await pick('small')
  assert.equal(await p.isVisible('#progress'), false)
  releaseSlow()
  await p.waitForTimeout(150)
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
      notice: 'Use Copy for this selection.',
    })
  })
  await p.waitForSelector('#prior')
  await checkCaret(p)
  assert.equal(await p.inputValue('#original'), 'Da li možemo da pomerimo sastanak?')
  assert.equal(await p.inputValue('#draft'), '')
  assert.equal(requests.length, sent)
  await p.fill('#draft', 'New Teams draft')
  assert.equal(await p.isDisabled('#replace'), true)
  await p.click('#prior')
  await checkCaret(p)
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
  await p.locator('.scroll').evaluate((e) => (e.scrollTop = 0))
  await p.screenshot({ path: 'out/settings-preview.png', animations: 'disabled' })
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
  await second.screenshot({ path: 'out/teams-preview.png', animations: 'disabled' })
  if (process.platform === 'darwin') {
    assert.equal(await second.isVisible('#close'), false)
    await second.emulateMedia({ colorScheme: 'dark' })
    await second.screenshot({ path: 'out/dark-preview.png', animations: 'disabled' })
    await second.click('#model')
    await second.screenshot({ path: 'out/picker-dark.png', animations: 'disabled' })
    await second.press('#filter', 'Escape')
    await second.emulateMedia({ colorScheme: 'light' })
  }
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
  await second.screenshot({ path: 'out/small-preview.png', animations: 'disabled' })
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
  releaseSlow()
  await second.waitForTimeout(150)
  assert.equal(await second.isVisible('#progress'), false)
  assert.equal(await second.inputValue('#draft'), '')
  assert.equal(await second.isDisabled('#replace'), true)
  assert.ok(!(await second.innerText('#status')).includes('expired'))
  // Test automatic translation independently of typing and replacement support.
  await second.click('#preferences')
  assert.equal(await second.isChecked('#auto'), false)
  await second.check('#auto')
  await second.click('#save')
  await second.waitForSelector('#settings', { state: 'hidden' })
  const automatic = requests.length
  for (const [index, data] of [
    { text: 'Selected text', source: 'TextEdit', target: 'selection' },
    {
      text: 'Prvi red\r\nDrugi red',
      source: 'Microsoft Teams',
      target: 'draft',
      notice: 'Review the entire draft before replacing it.',
    },
    {
      text: 'Teams selection',
      source: 'Microsoft Teams',
      target: 'teams',
      notice: 'Teams selection will be checked before pasting.',
    },
    { text: 'Copy only', source: 'Browser', notice: 'Use Copy for this selection.' },
  ].entries()) {
    await app.evaluate(
      ({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('open', data),
      data
    )
    const normalized = data.text.replaceAll('\r\n', '\n')
    await second.waitForFunction(
      (text) =>
        document.querySelector('#original').value === text &&
        document.querySelector('#draft').value.startsWith('Can you'),
      normalized
    )
    assert.equal(requests.length, automatic + index + 1)
    await checkCaret(second)
    assert.equal(await second.isVisible('#progress'), false)
    assert.equal(requests.at(-1).model, 'small')
    assert.equal(requests.at(-1).messages[1].content, normalized)
    assert.equal(await second.isEnabled('#replace'), !!data.target)
  }
  await openDraft('Selected text')
  await second.waitForFunction(() => document.querySelector('#draft').value.startsWith('Can you'))
  assert.equal(requests.length, automatic + 4)
  assert.match(await second.innerText('#status'), /Reused/)
  await second.click('#prior')
  await second.waitForTimeout(400)
  assert.equal(requests.length, automatic + 4)
  await openDraft('   ')
  await second.waitForTimeout(400)
  assert.equal(requests.length, automatic + 4)
  await second.click('#preferences')
  await second.uncheck('#live')
  await second.click('#save')
  await second.waitForSelector('#settings', { state: 'hidden' })
  await openDraft('Without typing mode')
  await second.waitForFunction(() => document.querySelector('#draft').value.startsWith('Can you'))
  assert.equal(requests.length, automatic + 5)
  await openDraft('')
  await second.waitForTimeout(400)
  assert.equal(requests.length, automatic + 5)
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
  await app.close()
  const editor = await launch(true)
  const bar = app.windows().find((w) => w !== editor) ?? (await app.waitForEvent('window', { timeout: 5000 }))
  bar.setDefaultTimeout(5000)
  bar.on('pageerror', (e) => console.error(e.message))
  const initial = requests.length
  await bar.waitForSelector('#spark')
  const toolbarCorner = () =>
    app.evaluate(({ BrowserWindow }) => {
      const panel = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/bar.html'))
      const { x, y, width, height } = panel.getBounds()
      return [x + width, y + height]
    })
  if (process.platform === 'darwin') assert.deepEqual(await toolbarCorner(), [506, 454])
  await bar.click('#spark')
  await bar.waitForSelector('#models')
  if (process.platform === 'darwin') assert.deepEqual(await toolbarCorner(), [506, 454])
  await bar.screenshot({ path: 'out/bar-preview.png', omitBackground: true })
  if (process.platform === 'darwin') {
    await bar.emulateMedia({ colorScheme: 'dark' })
    await bar.screenshot({ path: 'out/bar-dark.png', animations: 'disabled', omitBackground: true })
  }
  assert.match(await bar.innerText('#model'), /small/)
  await bar.click('#models')
  await bar.getByText('Ollama · large').click()
  assert.equal(requests.length, initial)
  await bar.getByText('Make Concise').click()
  await editor.waitForFunction(() => document.querySelector('#draft').value.startsWith('Could you'))
  await checkCaret(editor)
  assert.equal(requests.length, initial + 1)
  assert.equal(requests.at(-1).model, 'large')
  assert.match(requests.at(-1).messages[0].content, /Shorten/)
  assert.equal(await editor.inputValue('#action'), 'Make Concise')
  assert.equal(await editor.innerText('#run span'), 'Retry')
  assert.equal(await editor.isEnabled('#replace'), true)
  assert.equal(
    JSON.parse(JSON.parse(readFileSync(join(dir, 'preferences.json'), 'utf8')).settings.defaultKey)[2],
    'small'
  )
  await editor.click('#run')
  await editor.waitForFunction(() => !document.querySelector('#draft').readOnly)
  assert.equal(requests.length, initial + 2)
  if (process.platform === 'win32') {
    await app.evaluate(() => {
      const platform = globalThis.platform
      const replace = platform.replace
      platform.replace = async () => {
        platform.replace = replace
        throw Error('Cannot restore focus. Use Copy.')
      }
    })
    await editor.fill('#draft', 'Reviewed result for manual paste')
    await editor.click('#replace')
    await editor.waitForSelector('#status.error')
    assert.match(await editor.innerText('#status'), /Cannot restore focus/)
    assert.equal(await editor.inputValue('#draft'), 'Reviewed result for manual paste')
    assert.equal(await editor.isEnabled('#copy'), true)
    assert.equal(await editor.isDisabled('#replace'), true)
    assert.equal(requests.length, initial + 2)
  }
  await editor.click('#preferences')
  assert.match(
    await editor.textContent('#timings'),
    /Show editor \d+ ms .*Capture \d+ ms .*First text \d+ ms .*Total translation \d+ ms/
  )
  assert.equal(await editor.isChecked('#floating'), true)
  await editor.uncheck('#floating')
  await editor.check('#instant')
  const macKeys = process.platform === 'darwin'
  const standard = macKeys ? '⌘⌥T' : 'Ctrl+Alt+Shift+E'
  assert.equal(await editor.innerText('#instantKey'), standard)
  await editor.click('#instantKey')
  await editor.press('#instantKey', 'Escape')
  assert.equal(await editor.innerText('#instantKey'), standard)
  await editor.click('#instantKey')
  await editor.press('#instantKey', 'Control+Alt+J')
  assert.equal(await editor.innerText('#instantKey'), macKeys ? '⌃⌥J' : 'Ctrl+Alt+J')
  await editor.click('#resetInstant')
  assert.equal(await editor.innerText('#instantKey'), standard)
  await editor.click('#instantKey')
  await editor.press('#instantKey', 'Control+Alt+J')
  await editor.screenshot({ path: 'out/instant-settings.png' })
  await editor.selectOption('#profile', 'Technical')
  await editor.locator('details').filter({ hasText: 'Personal dictionary' }).locator('summary').click()
  await editor.fill('#dictionary', 'First = Start\ninternal = private')
  await editor.click('#save')
  await editor.waitForSelector('#settings', { state: 'hidden' })
  assert.equal(JSON.parse(readFileSync(join(dir, 'preferences.json'), 'utf8')).settings.floating, false)
  const savedSettings = JSON.parse(readFileSync(join(dir, 'preferences.json'), 'utf8')).settings
  assert.equal(savedSettings.instantShortcut, macKeys ? 'Control+Option+J' : 'Control+Alt+J')
  await editor.click('#preferences')
  assert.equal(await editor.innerText('#instantKey'), macKeys ? '⌃⌥J' : 'Ctrl+Alt+J')
  await editor.click('#resetInstant')
  await editor.click('#save')
  await editor.waitForSelector('#settings', { state: 'hidden' })
  // Exercise the shortcut IPC and the real capture/open sequence with a
  // delayed stand-in for the native field, including the position change.
  if (process.platform === 'darwin') {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
      win.setPosition(25, 25)
      win.webContents.send('shortcut')
    })
    await editor.waitForSelector('#capturing')
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().endsWith('/index.html'))
          .getPosition()
      ),
      [25, 25]
    )
    await editor.waitForFunction(
      () =>
        document.querySelector('#original').value === 'First line\nSecond line' &&
        document.querySelector('#draft').value.startsWith('Can you')
    )
    await checkCaret(editor)
    assert.equal(requests.at(-1).messages[1].content, 'First line\nSecond line')
    assert.equal(await editor.isEnabled('#replace'), true)
    const count = requests.length
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))
      win.webContents.send('open', {
        text: '',
        source: 'Manual input',
        captureMs: 321,
        notice: 'Couldn’t read the Teams draft.',
      })
    })
    await editor.waitForSelector('#status.error')
    assert.equal(await editor.innerText('#source'), 'No text captured')
    assert.equal(await editor.isEnabled('#replace'), false)
    assert.equal(requests.length, count)
  }
  await app.evaluate(async () => {
    const cancel = globalThis.instantReplace()
    await globalThis.instantReplace()
    await cancel
  })
  assert.deepEqual(await app.evaluate(() => globalThis.replacements), [])
  // Keep the capture, model and paste pending independently. The progress
  // panel must work even with the optional Teams toolbar switched off.
  const expectPhase = (phase) =>
    bar.waitForFunction(
      (text) =>
        !document.querySelector('#instant').hidden && document.querySelector('#phase').textContent === text,
      phase
    )
  const noProgress = () => bar.waitForSelector('#instant', { state: 'hidden' })
  const delayInstant = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No instant model request')), 8000)
      holdInstant = (release) => {
        clearTimeout(timer)
        resolve(release)
      }
    })
  const delayed = delayInstant()
  await app.evaluate(() => {
    const platform = globalThis.platform
    const capture = platform.capture
    const replace = platform.replace
    platform.capture = async (...args) => {
      await new Promise((resolve) => (globalThis.resumeCapture = resolve))
      platform.capture = capture
      return capture(...args)
    }
    platform.replace = async (...args) => {
      await new Promise((resolve) => (globalThis.resumePaste = resolve))
      platform.replace = replace
      return replace(...args)
    }
    platform.onTeamsChange(true)
    globalThis.runningInstant = globalThis.instantReplace()
  })
  await expectPhase('Reading…')
  await app.evaluate(() => globalThis.resumeCapture())
  await expectPhase('Translating…')
  await bar.waitForFunction(() => document.querySelector('#elapsed').textContent.endsWith('s'))
  const respond = await delayed
  assert.ok(!(await bar.innerText('#instant')).includes('First line'))
  assert.equal(await bar.isVisible('#spark'), false)
  await bar.screenshot({ path: 'out/instant-progress.png', omitBackground: true })
  await app.evaluate(() => globalThis.platform.onTeamsChange(false))
  await noProgress()
  await app.evaluate(() => globalThis.platform.onTeamsChange(true))
  await expectPhase('Translating…')
  respond()
  await expectPhase('Replacing…')
  await app.evaluate(async () => {
    globalThis.resumePaste()
    await globalThis.runningInstant
  })
  await noProgress()
  assert.deepEqual(await app.evaluate(() => globalThis.replacements), ['Can you check the MR by Friday?'])
  assert.match(requests.at(-1).messages[0].content, /technical English/)
  assert.match(requests.at(-1).messages[0].content, /Start/)
  assert.doesNotMatch(requests.at(-1).messages[0].content, /private/)
  const delayedCancel = delayInstant()
  await app.evaluate(() => {
    globalThis.platform.onTeamsChange(true)
    globalThis.runningInstant = globalThis.instantReplace()
  })
  await expectPhase('Translating…')
  const respondLate = await delayedCancel
  await app.evaluate(async () => {
    await globalThis.instantReplace()
    await globalThis.runningInstant
  })
  respondLate()
  await noProgress()
  assert.equal(await app.evaluate(() => globalThis.replacements.length), 1)
  // Simulate selecting a phrase including its trailing separator. A model
  // returning the same words must not trigger a paste or silently disappear.
  await app.evaluate(async () => {
    const platform = globalThis.platform
    const capture = platform.capture
    platform.capture = async () => ({ target: 'test-target', text: ' Can you check the MR by Friday? ' })
    platform.onTeamsChange(true)
    await globalThis.instantReplace()
    platform.capture = capture
  })
  await expectPhase('✓ No changes')
  assert.equal(await bar.isVisible('.spinner'), false)
  assert.equal(await app.evaluate(() => globalThis.replacements.length), 1)
  await noProgress()
  await app.evaluate(async () => {
    const platform = globalThis.platform
    const capture = platform.capture
    platform.capture = async () => ({ target: 'test-target', text: ' Možeš li da proveriš MR do petka? ' })
    platform.onTeamsChange(true)
    await globalThis.instantReplace()
    platform.capture = capture
  })
  assert.equal(await app.evaluate(() => globalThis.replacements.at(-1)), ' Can you check the MR by Friday? ')
  // Losing focus after the translation must never cause a second request or
  // leave an active replacement target. Recovery is explicitly requested.
  const beforeFailure = requests.length
  await app.evaluate(async () => {
    globalThis.platform.replace = async () => {
      throw Error('Teams focus changed.')
    }
    await globalThis.instantReplace()
    await globalThis.reviewInstant()
  })
  await editor.waitForFunction(() => document.querySelector('#status').textContent.includes('lost focus'))
  await noProgress()
  assert.equal(await editor.inputValue('#original'), 'First line\nSecond line')
  assert.equal(await editor.inputValue('#draft'), 'Can you check the MR by Friday?')
  assert.equal(await editor.isEnabled('#copy'), true)
  assert.equal(await editor.isDisabled('#replace'), true)
  assert.equal(requests.length, beforeFailure + 1)
  await editor.fill('#draft', 'Edited recovery')
  await app.evaluate(() => globalThis.reviewInstant())
  assert.equal(await editor.inputValue('#draft'), 'Edited recovery')
  assert.equal(requests.length, beforeFailure + 1)
  console.log('Electron smoke passed with synthetic local models. No external requests.')
} finally {
  if (app) await app.close().catch(() => {})
  server.close()
  rmSync(dir, { force: true, recursive: true })
}
