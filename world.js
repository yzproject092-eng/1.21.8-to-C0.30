'use strict'
const { SX, SY, SZ } = require('./protocol')

/* ------------------------- сборка мира ------------------------- */
function computeOrigin (pos, game) {
  const minY = game?.minY ?? -64
  const height = game?.height ?? 384
  const y = Math.max(minY, Math.min(minY + height - SY, Math.floor(pos.y) - 32))
  return { x: Math.floor(pos.x) - SX / 2, y, z: Math.floor(pos.z) - SZ / 2 }
}

/** Окно мира: id блоков ClassiCube (0..767), порядок (y * SZ + z) * SX + x. */
function buildLevelRaw (world, origin, stateMap) {
  const out = new Uint16Array(SX * SY * SZ)
  const pos = { x: 0, y: 0, z: 0 }
  for (let cz = origin.z >> 4; cz <= (origin.z + SZ - 1) >> 4; cz++) {
    for (let cx = origin.x >> 4; cx <= (origin.x + SX - 1) >> 4; cx++) {
      const col = world.getColumn(cx, cz)
      if (!col) continue // не загружен -> воздух
      for (let lz = 0; lz < 16; lz++) {
        const z = cz * 16 + lz - origin.z
        if (z < 0 || z >= SZ) continue
        for (let lx = 0; lx < 16; lx++) {
          const x = cx * 16 + lx - origin.x
          if (x < 0 || x >= SX) continue
          pos.x = lx; pos.z = lz
          for (let y = 0; y < SY; y++) {
            pos.y = origin.y + y
            out[(y * SZ + z) * SX + x] = stateMap[col.getBlockStateId(pos)]
          }
        }
      }
    }
  }
  return out
}

/** Буферы уровня для отправки: младшие байты и (для ExtendedBlocks) старшие, каждый с размером впереди. */
function encodeLevel (grid, wire, wide) {
  const lower = Buffer.alloc(4 + grid.length)
  lower.writeInt32BE(grid.length, 0)
  const upper = wide ? Buffer.from(lower) : null
  for (let i = 0; i < grid.length; i++) {
    const id = wire(grid[i])
    lower[4 + i] = id & 255
    if (upper) upper[4 + i] = id >> 8
  }
  return upper ? [lower, upper] : [lower]
}

/**
 * Сравнивает чанк Paper с уже отправленным уровнем (grid),
 * обновляет grid и возвращает только изменившиеся блоки.
 */
function diffColumn (world, origin, stateMap, grid, cx, cz, y0 = 0, y1 = SY) {
  const changes = []
  const col = world.getColumn(cx, cz)
  if (!col) return changes
  const pos = { x: 0, y: 0, z: 0 }
  for (let lz = 0; lz < 16; lz++) {
    const z = cz * 16 + lz - origin.z
    if (z < 0 || z >= SZ) continue
    for (let lx = 0; lx < 16; lx++) {
      const x = cx * 16 + lx - origin.x
      if (x < 0 || x >= SX) continue
      pos.x = lx; pos.z = lz
      for (let y = Math.max(0, y0); y < Math.min(SY, y1); y++) {
        pos.y = origin.y + y
        const id = stateMap[col.getBlockStateId(pos)]
        const i = (y * SZ + z) * SX + x
        if (grid[i] === id) continue
        grid[i] = id
        changes.push({ x, y, z, index: i, block: id })
      }
    }
  }
  return changes
}

/** То же для небольшого бокса (мировые координаты ног игрока): земля под ним и рядом. */
function diffAround (world, origin, stateMap, grid, feet, r = 2, down = 4, up = 2) {
  const changes = []
  const fx = Math.floor(feet.x); const fy = Math.floor(feet.y); const fz = Math.floor(feet.z)
  const pos = { x: 0, y: 0, z: 0 }
  for (let wz = fz - r; wz <= fz + r; wz++) {
    for (let wx = fx - r; wx <= fx + r; wx++) {
      const col = world.getColumn(wx >> 4, wz >> 4)
      const x = wx - origin.x; const z = wz - origin.z
      if (!col || x < 0 || z < 0 || x >= SX || z >= SZ) continue
      pos.x = wx & 15; pos.z = wz & 15
      for (let wy = fy - down; wy <= fy + up; wy++) {
        const y = wy - origin.y
        if (y < 0 || y >= SY) continue
        pos.y = wy
        const id = stateMap[col.getBlockStateId(pos)]
        const i = (y * SZ + z) * SX + x
        if (grid[i] === id) continue
        grid[i] = id
        changes.push({ x, y, z, index: i, block: id })
      }
    }
  }
  return changes
}

module.exports = { computeOrigin, buildLevelRaw, encodeLevel, diffColumn, diffAround }
