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
  await p.click('#restore')
  assert.equal(await p.inputValue('#draft'), await p.inputValue('#original'))
  await p.click('#preferences')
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
  assert.ok(!readFileSync(join(dir, 'preferences.json'), 'utf8').includes('petka'))
  assert.equal(requests[1].messages[1].content, 'Možeš li da proveriš MR do petka?')
  console.log('Electron smoke passed with synthetic local models. No external requests.')
} finally {
  if (app) await app.close().catch(() => {})
  server.close()
  rmSync(dir, { force: true, recursive: true })
}
