'use strict'
/*
 * Ядро классического протокола c0.30 (protocol 7).
 * CPE-расширения и их пакеты — в cpe.js.
 */

// Размер окна мира (Classic: x, y(высота), z)
const SX = 128
const SY = 128
const SZ = 128
const EYE = 51 / 32 // смещение глаз в Classic-протоколе

// Размеры пакетов клиента (opcode -> байт)
const C2S = { 0x13: 2, 0x00: 131, 0x05: 9, 0x08: 10, 0x0d: 66, 0x10: 67, 0x11: 69, 0x22: 15, 0x2b: 4, 0x39: 5, 0x3a: 9 }

const str64 = s => {
  const b = Buffer.alloc(64, 0x20)
  b.write(String(s).replace(/[^\x20-\x7e]/g, '?').slice(0, 64), 'latin1')
  return b
}
const readStr = (b, o) => b.toString('latin1', o, o + 64).trimEnd()
const fx = v => Math.max(-32768, Math.min(32767, Math.round(v * 32)))

function pkt (op, size, fill) {
  const b = Buffer.alloc(size)
  b[0] = op
  fill(b)
  return b
}

const P = {
  ident: (name, motd) => Buffer.concat([Buffer.from([0x00, 7]), str64(name), str64(motd), Buffer.from([0])]),
  ping: () => Buffer.from([0x01]),
  levelInit: () => Buffer.from([0x02]),
  levelData: (data, len, pct) => {
    const b = Buffer.alloc(1028)
    b[0] = 0x03; b.writeInt16BE(len, 1); data.copy(b, 3, 0, len); b[1027] = pct
    return b
  },
  levelDone: () => pkt(0x04, 7, b => { b.writeInt16BE(SX, 1); b.writeInt16BE(SY, 3); b.writeInt16BE(SZ, 5) }),
  setBlock: (x, y, z, t, wide) => pkt(0x06, wide ? 9 : 8, b => {
    b.writeInt16BE(x, 1); b.writeInt16BE(y, 3); b.writeInt16BE(z, 5)
    if (wide) b.writeUInt16BE(t, 7); else b[7] = t
  }),
  spawn: (id, name, x, y, z, yaw, pitch) => Buffer.concat([
    Buffer.from([0x07, id & 255]), str64(name),
    pkt(0, 8, b => { b.writeInt16BE(fx(x), 0); b.writeInt16BE(fx(y), 2); b.writeInt16BE(fx(z), 4); b[6] = yaw; b[7] = pitch })
  ]),
  teleport: (id, x, y, z, yaw, pitch) => pkt(0x08, 10, b => {
    b[1] = id & 255; b.writeInt16BE(fx(x), 2); b.writeInt16BE(fx(y), 4); b.writeInt16BE(fx(z), 6); b[8] = yaw; b[9] = pitch
  }),
  despawn: id => Buffer.from([0x0c, id & 255]),
  message: (text, type = 0) => Buffer.concat([Buffer.from([0x0d, type]), str64(text)]),
  kick: reason => Buffer.concat([Buffer.from([0x0e]), str64(reason)])
}

const yawByte = rad => Math.round((((rad * 180 / Math.PI) + 180) % 360 + 360) % 360 * 256 / 360) & 255

module.exports = {
  C2S, str64, readStr, fx, pkt, P,
  SX, SY, SZ, EYE, yawByte
}
