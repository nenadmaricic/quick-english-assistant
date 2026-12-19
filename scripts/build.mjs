import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { Resvg } from '@resvg/resvg-js'
const target = process.argv[2] || process.platform
mkdirSync('out', { recursive: true })
const icon = (name) => readFileSync('node_modules/lucide-static/icons/' + name + '.svg', 'utf8')
for (const [page, style] of [
  ['index', 'editor'],
  ['bar', 'bar'],
]) {
  const html = readFileSync('src/renderer/' + page + '.html', 'utf8').replace(/@icon\(([\w-]+)\)/g, (_, id) =>
    icon(id)
  )
  writeFileSync('out/' + page + '.html', html)
  copyFileSync('src/renderer/' + style + '.css', 'out/' + style + '.css')
}
copyFileSync('src/renderer/mac.css', 'out/mac.css')
const notices = ['lucide-static/LICENSE', 'jose/LICENSE.md', 'eventsource-parser/LICENSE']
writeFileSync(
  'out/NOTICES.txt',
  notices.map((name) => name + '\n' + readFileSync('node_modules/' + name, 'utf8')).join('\n\n')
)
const glyph = icon('languages').replace(/<!--.*-->/, '')
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect fill="#4b43c6" x="1" y="1" width="30" height="30" rx="8"/>' +
  glyph.replace('<svg', '<svg x="4" y="4"').replace('currentColor', 'white') +
  '</svg>'
// A rounded macOS icon with a transparent safe area and a template menu bar glyph.
const macIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="blue" x1="0" y1="0" x2=".3" y2="1">
      <stop stop-color="#65caff"/><stop offset=".54" stop-color="#087dff"/><stop offset="1" stop-color="#094fd1"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#a2e4ff"/><stop offset="1" stop-color="#1251bc"/>
    </linearGradient>
    <path id="tile" d="M64 12 C86 12 97 12 106 21 S116 42 116 64 116 98 106 107 86 116 64 116 31 116 22 107 12 86 12 64 12 30 22 21 42 12 64 12Z"/>
  </defs>
  <use href="#tile" transform="translate(0 2)" fill="#051431" opacity=".16"/>
  <use href="#tile" fill="url(#blue)" stroke="url(#rim)" stroke-width="1.4"/>
  <g transform="translate(26 26) scale(3.15)">${glyph.replace('currentColor', 'white')}</g>
</svg>`
for (const [name, source, width] of [
  ['trayTemplate', glyph.replace('currentColor', 'black'), 18],
  ['tray', svg, 32],
  ['icon', target === 'darwin' ? macIcon : svg, 1024],
]) {
  writeFileSync(
    'out/' + name + '.png',
    new Resvg(source, { fitTo: { mode: 'width', value: width } }).render().asPng()
  )
}
await build({
  entryPoints: { main: 'src/main/main.ts', preload: 'src/preload.ts', 'bar-preload': 'src/bar-preload.ts' },
  outdir: 'out',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
})
await build({
  entryPoints: ['src/renderer/editor.ts', 'src/renderer/bar.ts'],
  outdir: 'out',
  bundle: true,
  platform: 'browser',
  target: 'chrome130',
})
const run = (program, args) => execFileSync(program, args, { stdio: 'inherit' })
if (target === 'darwin') {
  run('clang++', [
    '-std=c++17',
    '-O2',
    '-fobjc-arc',
    'native/mac.mm',
    '-framework',
    'Cocoa',
    '-framework',
    'Carbon',
    '-o',
    'out/bridge',
  ])
} else if (target === 'win32') {
  run('dotnet', ['publish', 'native/windows/Bridge.csproj', '-c', 'Release', '-o', 'out/windows'])
}
