const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')

fs.copyFileSync('../webui/frontend/app/assets/images/logo.png', 'out/logo.png')
if (process.platform === 'darwin') {
  const icons = 'out/icon.iconset'
  fs.mkdirSync(icons, { recursive: true })
  for (const edge of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(edge * scale)
      const file = 'icon_' + edge + 'x' + edge + (scale === 2 ? '@2x' : '') + '.png'
      execFileSync('sips', ['-z', pixels, pixels, 'out/logo.png', '--out', path.join(icons, file)])
    }
  }
  execFileSync('iconutil', ['-c', 'icns', icons, '-o', 'out/icon.icns'])
}
