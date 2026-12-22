'use strict'
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

// корень проекта; если .cw там нет, смотрим уровнем выше (так искала прежняя версия)
const DIRS = [path.join(__dirname, '..'), path.join(__dirname, '..', '..')]
const hasCw = d => { try { return fs.readdirSync(d).some(f => /\.cw$/i.test(f)) } catch { return false } }
const ROOT = DIRS.find(hasCw) || DIRS[0]

/* ---- определения блоков из .cw (ClassicWorld): Metadata.CPE.BlockDefinitions ---- */
function readNbt (buf) {
  let p = 0
  const str = () => { const n = buf.readUInt16BE(p); p += 2; return buf.toString('utf8', p, (p += n)) }
  const val = t => {
    switch (t) {
      case 1: return buf.readInt8(p++)
      case 2: { const v = buf.readInt16BE(p); p += 2; return v }
      case 3: { const v = buf.readInt32BE(p); p += 4; return v }
      case 4: case 6: p += 8; return 0
      case 5: { const v = buf.readFloatBE(p); p += 4; return v }
      case 7: { const n = buf.readInt32BE(p); p += 4; const v = n <= 64 ? Array.from(buf.subarray(p, p + n)) : null; p += n; return v }
      case 8: return str()
      case 9: { const et = buf[p]; const n = buf.readInt32BE(p + 1); p += 5; return Array.from({ length: n }, () => val(et)) }
      case 10: { const o = {}; for (;;) { const tt = buf[p++]; if (!tt) return o; const k = str(); o[k] = val(tt) } }
      case 11: { const n = buf.readInt32BE(p); p += 4 + 4 * n; return null }
      case 12: { const n = buf.readInt32BE(p); p += 4 + 8 * n; return null }
    }
    throw new Error('nbt: тег ' + t)
  }
  p++; str(); return val(10)
}
const CW_FILE = process.env.BLOCKDEFS || (fs.readdirSync(ROOT).sort().find(f => /\.cw$/i.test(f)) || '')

let cwCache
function readCw () {
  if (cwCache) return cwCache
  cwCache = []
  if (!CW_FILE) return cwCache
  try {
    const root = readNbt(zlib.gunzipSync(fs.readFileSync(path.resolve(ROOT, CW_FILE))))
    cwCache = Object.values(root.Metadata?.CPE?.BlockDefinitions || {})
  } catch (e) { console.warn('[blockdefs]', e.message) }
  return cwCache
}

module.exports = { readCw, readNbt, CW_FILE }
