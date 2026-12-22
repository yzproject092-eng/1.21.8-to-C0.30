'use strict'
const { Vec3 } = require('vec3')

/* ------------------------- коллизии ------------------------- */
// Хитбокс игрока Paper: 0.6 x 1.8. Хитбокс клиента Classic уже (по моим данным у ClassiCube около
// 0.54 x 1.76), да ещё координаты округляются до 1/32 блока. Поэтому, упираясь в стену, клиент
// оказывается на ~0.03 внутри блока С ТОЧКИ ЗРЕНИЯ Paper, и тот откатывает игрока назад.
// pushOut() сдвигает позицию бота ровно настолько, чтобы хитбокс Paper не пересекал блоки.
const HALF_W = 0.3
const HEIGHT = 1.8
const PUSH_EPS = 1e-3
const MAX_PUSH = 0.5 // более глубокое пересечение не трогаем (это уже не округление)

function pushOut (bot, pos) {
  for (let iter = 0; iter < 4; iter++) {
    const x0 = pos.x - HALF_W; const x1 = pos.x + HALF_W
    const y0 = pos.y; const y1 = pos.y + HEIGHT
    const z0 = pos.z - HALF_W; const z1 = pos.z + HALF_W
    let best = null
    for (let bx = Math.floor(x0); bx < x1; bx++) {
      for (let by = Math.floor(y0); by < y1; by++) {
        for (let bz = Math.floor(z0); bz < z1; bz++) {
          const blk = bot.blockAt(new Vec3(bx, by, bz))
          if (!blk) continue
          const shapes = blk.shapes ?? (blk.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : [])
          for (const s of shapes) {
            const sx0 = bx + s[0]; const sy0 = by + s[1]; const sz0 = bz + s[2]
            const sx1 = bx + s[3]; const sy1 = by + s[4]; const sz1 = bz + s[5]
            if (x0 >= sx1 || x1 <= sx0 || y0 >= sy1 || y1 <= sy0 || z0 >= sz1 || z1 <= sz0) continue
            for (const c of [[x1 - sx0, -1, 'x'], [sx1 - x0, 1, 'x'], [y1 - sy0, -1, 'y'], [sy1 - y0, 1, 'y'], [z1 - sz0, -1, 'z'], [sz1 - z0, 1, 'z']]) {
              if (!best || c[0] < best[0]) best = c
            }
          }
        }
      }
    }
    if (!best || best[0] > MAX_PUSH) return
    pos[best[2]] += best[1] * (best[0] + PUSH_EPS)
  }
}

module.exports = { pushOut }
