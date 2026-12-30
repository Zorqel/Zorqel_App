// Makes the app icon and the small picture for the window from build/logo.png. Run with: npx electron scripts/icon.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { app, BrowserWindow } from 'electron'
app.whenReady().then(draw)

async function draw() {
  const w = new BrowserWindow({ show: false })
  await w.loadURL('data:text/html,<p>')
  const logo = `data:image/png;base64,${readFileSync('build/logo.png').toString('base64')}`
  /** The logo in a square, made smaller in halves so that fine edges stay smooth. */
  const square = async (size, part) => Buffer.from(await w.webContents.executeJavaScript(`(async () => {
    const i = new Image(); i.src = ${JSON.stringify(logo)}; await i.decode()
    let c = i, cw = i.width, ch = i.height; const f = ${size} * ${part} / Math.max(cw, ch), W = cw * f, H = ch * f
    const canvas = (a, b) => { const x = document.createElement('canvas'); x.width = a; x.height = b; const g = x.getContext('2d'); g.imageSmoothingQuality = 'high'; return [x, g] }
    while (cw / 2 > W) { const [x, g] = canvas(Math.round(cw / 2), Math.round(ch / 2)); g.drawImage(c, 0, 0, x.width, x.height); c = x; cw = x.width; ch = x.height }
    const [o, g] = canvas(${size}, ${size}); g.drawImage(c, (${size} - W) / 2, (${size} - H) / 2, W, H); return o.toDataURL('image/png').split(',')[1]
  })()`), 'base64')
  const pngs = []
  for (const s of [16, 20, 24, 32, 40, 48, 64, 128, 256]) pngs.push([s, await square(s, s < 48 ? 1 : 0.94)])
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4)
  let at = head.length
  pngs.forEach(([s, png], i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(png.length, o + 8); head.writeUInt32LE(at, o + 12); at += png.length })
  writeFileSync('build/icon.ico', Buffer.concat([head, ...pngs.map(([, p]) => p)]))
  writeFileSync('build/icon.png', await square(512, 0.94))
  writeFileSync('src/renderer/src/logo.png', await square(256, 1))
  // To look at: every size, on light and dark.
  if (process.argv.at(-1).endsWith('.sheet.png')) {
    await w.setContentSize(760, 420)
    await w.loadURL(`data:text/html,${encodeURIComponent(`<style>*{margin:0}div{height:210px;display:flex;align-items:center;gap:22px;padding:0 20px}</style>${['#f3f5f7', '#12171b'].map((b) => `<div style="background:${b}">${pngs.filter(([s]) => s <= 128).map(([s, p]) => `<img width=${s} height=${s} src="data:image/png;base64,${p.toString('base64')}">`).join('')}</div>`).join('')}`)}`)
    await new Promise((r) => setTimeout(r, 400))
    writeFileSync(process.argv.at(-1), (await w.webContents.capturePage()).toPNG())
  }
  app.quit()
}
