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
for (const [name, source, width] of [
  ['trayTemplate', glyph.replace('currentColor', 'black'), 18],
  ['tray', svg, 32],
  ['icon', svg, 1024],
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
