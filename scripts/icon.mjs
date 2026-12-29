// Draws the app icon from the Zorqel mark. Run with: npx electron scripts/icon.mjs
import { writeFileSync } from 'node:fs'
import { app, BrowserWindow } from 'electron'
app.disableHardwareAcceleration()
app.whenReady().then(draw)

async function draw() {
const w = new BrowserWindow({ show: false, width: 256, height: 256, frame: false, transparent: true, webPreferences: { offscreen: { deviceScaleFactor: 1 } } })
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#17212a"/><g fill="#fff"><path d="M7 8h18l-4 5H7z"/><path d="M11 19h14v5H7z"/></g><path fill="#63d6b8" d="M19.5 14h4l-11 4h-4z"/></svg>'
await w.loadURL(`data:text/html,${encodeURIComponent(`<style>*{margin:0;overflow:hidden}svg{display:block}</style>${svg}`)}`)
await new Promise((r) => setTimeout(r, 500))
const image = await w.webContents.capturePage()
const pngs = [16, 24, 32, 48, 64, 128, 256].map((s) => [s, image.resize({ width: s, height: s, quality: 'best' }).toPNG()])
const head = Buffer.alloc(6 + 16 * pngs.length)
head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4)
let at = head.length
pngs.forEach(([s, png], i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(png.length, o + 8); head.writeUInt32LE(at, o + 12); at += png.length })
writeFileSync('build/icon.ico', Buffer.concat([head, ...pngs.map(([, p]) => p)]))
writeFileSync('build/icon.png', image.toPNG())
app.quit()
}
