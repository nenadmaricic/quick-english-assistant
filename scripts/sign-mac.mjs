import { execFileSync } from 'node:child_process'
const bundle = 'dist/mac-arm64/Quick English Assistant.app'
execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' })
execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' })
