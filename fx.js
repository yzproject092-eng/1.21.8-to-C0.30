'use strict'
/* Отбрасывание (CPE VelocityControl) и частицы (CPE CustomParticles). */

// Та же формула высоты прыжка, что в ClassiCube (EntityComponents.c)
const yPosAt = (t, u) => Math.pow(2, -0.02914633510256746 * t) * (-49 * u - 196) - 4 * t + 50 * u + 196
function maxHeight (u) {
  if (u <= 0) return 0
  const t = Math.trunc(34.30961849 * Math.log2(0.247483075 * u + 0.9899323))
  return Math.max(yPosAt(t, u), yPosAt(t + 1, u), 0)
}

/**
 * 0x2F. Клиент считает каждое число "высотой прыжка" и сам переводит в скорость,
 * поэтому шлём высоту, которая даст нужную скорость (блоки/тик, как на сервере).
 * add: false — заменить скорость, true — прибавить.
 */
function velocityPacket (x, y, z, add) {
  const b = Buffer.alloc(16)
  b[0] = 0x2f
  ;[x, y, z].forEach((v, i) => {
    b.writeInt32BE(Math.round(Math.sign(v) * maxHeight(Math.min(Math.abs(v), 10)) * 10000), 1 + i * 4)
    b[13 + i] = add ? 0 : 1
  })
  return b
}

/* id эффекта: цвет, частиц за раз, размер (1/32 блока), разброс (блоки), скорость, гравитация, жизнь (с) */
const EFFECTS = {
  void:    [1, [110, 110, 110], 1, 3, 0.3, 0.03, 0, 2.5],
  smoke:   [2, [70, 70, 70], 2, 5, 0.1, 0.15, -0.2, 1.0],
  flame:   [3, [255, 170, 40], 1, 3, 0.05, 0.05, -0.05, 0.6, true],
  lava:    [4, [255, 110, 20], 1, 5, 0.3, 0.9, 1.5, 1.2, true],
  portal:  [5, [180, 60, 255], 3, 4, 0.6, 0.3, 0, 1.2, true],
  water:   [6, [70, 130, 255], 4, 3, 0.3, 0.5, 2, 0.7],
  red:     [7, [255, 30, 30], 2, 4, 0.3, 0.1, 0, 0.8, true],
  boom:    [8, [220, 220, 220], 12, 16, 1.5, 0.4, 0, 1.0],
  crit:    [9, [255, 250, 200], 4, 3, 0.3, 0.6, 0.5, 0.6, true],
  green:   [10, [90, 230, 90], 3, 4, 0.4, 0.2, 0, 0.9, true],
  drop:    [11, [255, 225, 60], 14, 4, 0.8, 0.5, -0.1, 0.9, true] // искры над выпавшим предметом
}

/** 0x30 DefineEffect: картинка — первые кадры дыма в particles.png клиента. */
function defineEffect ([id, rgb, count, size, spread, speed, gravity, life, bright]) {
  const b = Buffer.alloc(36)
  b[0] = 0x30; b[1] = id
  b[2] = 0; b[3] = 0; b[4] = 15; b[5] = 15
  b[6] = rgb[0]; b[7] = rgb[1]; b[8] = rgb[2]
  b[9] = 1; b[10] = count; b[11] = size
  b.writeInt32BE(3000, 12) // разброс размера 0.3
  b.writeUInt16BE(Math.round(spread * 32), 16)
  b.writeInt32BE(Math.round(speed * 10000), 18)
  b.writeInt32BE(Math.round(gravity * 10000), 22)
  b.writeInt32BE(Math.round(life * 10000), 26)
  b.writeInt32BE(3000, 30)
  b[34] = 0; b[35] = bright ? 1 : 0
  return b
}

function spawnEffect (id, x, y, z) {
  const b = Buffer.alloc(26)
  b[0] = 0x31; b[1] = id
  ;[x, y, z, x, y - 0.5, z].forEach((v, i) => b.writeInt32BE(Math.round(v * 32), 2 + i * 4)) // точка ниже: летят вверх
  return b
}

// частицы Paper -> наш эффект
const SERVER = [
  [/explosion|gust|sonic/, 'boom'], [/flame|fire/, 'flame'], [/lava/, 'lava'], [/portal|witch|dragon|enchant/, 'portal'],
  [/water|splash|bubble|rain|fishing/, 'water'], [/dust|heart|damage/, 'red'], [/happy|composter|totem/, 'green'],
  [/crit|sweep|firework|end_rod|spark|cloud|poof|snow/, 'crit'], [/smoke|ash|campfire|spore/, 'smoke']
]

// блоки, вокруг которых клиент Minecraft сам рисует частицы: [эффект, шанс, dx, dy, dz]
function ambientOf (name) {
  if (/(^|_)torch$/.test(name) && !/redstone/.test(name)) return ['flame', 1, 0.5, 0.75, 0.5]
  if (name === 'redstone_torch') return ['red', 0.5, 0.5, 0.75, 0.5]
  if (name === 'nether_portal') return ['portal', 0.3, 0.5, 0.5, 0.5]
  if (name === 'lava') return ['lava', 0.05, 0.5, 1.05, 0.5]
  if (/campfire$/.test(name)) return ['smoke', 1, 0.5, 0.9, 0.5]
  if (name === 'brewing_stand' || name === 'fire') return ['smoke', 0.5, 0.5, 0.8, 0.5]
  return null
}

const BURST_FIRST = 32 // id эффектов 32..95 - цветные, переиспользуются по кругу
const BURST_SLOTS = 64
const BURSTS = {
  break: { count: 40, size: 3, spread: 0.55, speed: 0.35, gravity: 1.6, life: 0.8 },
  dust: { count: 14, size: 4, spread: 0.5, speed: 0.25, gravity: 0.3, life: 0.5 }
}

class Fx {
  constructor (session) {
    this.s = session
    this.bot = session.bot
    this.budget = 0
    this.colored = new Map() // "вид:цвет" -> id эффекта
    this.nextColor = 0
    const data = session.br.mcData
    this.ambient = new Map() // stateId -> эффект
    this.bedrock = data.blocksByName.bedrock.defaultState
    for (const b of data.blocksArray) {
      const a = ambientOf(b.name)
      if (a) for (let i = b.minStateId; i <= b.maxStateId; i++) this.ambient.set(i, a)
    }
    const c = this.bot._client
    c.on('entity_velocity', p => {
      if (p.entityId !== this.bot.entity?.id) return
      const v = p.velocity || { x: p.velocityX, y: p.velocityY, z: p.velocityZ }
      this.velocity(v.x / 8000, v.y / 8000, v.z / 8000, false)
    })
    c.on('explosion', p => {
      const k = p.playerKnockback
      if (k) this.velocity(k.x, k.y, k.z, true)
      if (p.x !== undefined) this.spawn('boom', p.x, p.y, p.z)
    })
    // блок сломал кто-то другой (себе Paper это событие не шлёт, см. breakBlock)
    c.on('world_event', p => {
      if (p.effectId !== 2001 || !p.location) return
      this.blockBreak(p.location, p.data)
    })
    c.on('world_particles', p => {
      const type = String(p.particle?.type ?? '')
      const hit = SERVER.find(([re]) => re.test(type))
      if (!hit) return
      for (let i = 0; i < Math.max(1, Math.min(6, p.amount / 4)); i++) {
        const r = () => Math.random() * 2 - 1
        this.spawn(hit[1], p.x + r() * p.offsetX, p.y + r() * p.offsetY, p.z + r() * p.offsetZ)
      }
    })
    this.timer = setInterval(() => this.tick(), 500)
  }

  stop () { clearInterval(this.timer) }

  /** Частицы заданного цвета. Цвет в CPE задаётся в описании эффекта, поэтому описываем на лету. */
  burst (kind, rgb, x, y, z) {
    const s = this.s; const o = s.origin
    if (!s.ready || s.loading || !s.exts.has('CustomParticles')) return
    const me = this.bot.entity.position
    if (Math.abs(x - me.x) > 32 || Math.abs(z - me.z) > 32 || Math.abs(y - me.y) > 24) return
    const q = rgb.map(v => Math.min(255, Math.round(v / 8) * 8))
    const key = `${kind}:${q}`
    let id = this.colored.get(key)
    if (id === undefined) {
      id = BURST_FIRST + this.nextColor
      this.nextColor = (this.nextColor + 1) % BURST_SLOTS
      for (const [k, v] of this.colored) if (v === id) this.colored.delete(k)
      this.colored.set(key, id)
      const b = BURSTS[kind]
      s.send(defineEffect([id, q, b.count, b.size, b.spread, b.speed, b.gravity, b.life]))
    }
    s.send(spawnEffect(id, x - o.x, y - o.y, z - o.z))
  }

  blockBreak (pos, stateId) {
    const block = this.s.br.mcData.blocksByStateId[stateId]
    if (!block || block.name === 'air') return
    this.burst('break', this.s.map.color(stateId, block.name), pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)
  }

  /** Пыль из-под ног цвета блока, на который приземлились (чуть светлее). */
  landing (feet) {
    const under = this.bot.blockAt(feet.offset(0, -0.1, 0))
    if (!under || under.boundingBox !== 'block') return
    const rgb = this.s.map.color(under.stateId, under.name).map(v => v + (255 - v) * 0.25)
    this.burst('dust', rgb, feet.x, feet.y + 0.15, feet.z)
  }

  /** После загрузки уровня: заново описываем эффекты. */
  reset () {
    this.colored.clear()
    if (this.s.exts.has('CustomParticles')) for (const e of Object.values(EFFECTS)) this.s.send(defineEffect(e))
  }

  velocity (x, y, z, add) {
    if (this.s.ready && !this.s.loading && this.s.exts.has('VelocityControl')) this.s.send(velocityPacket(x, y, z, add))
  }

  /** Координаты мира Minecraft. */
  spawn (effect, x, y, z) {
    const s = this.s; const o = s.origin
    if (!s.ready || s.loading || !s.exts.has('CustomParticles') || this.budget <= 0) return
    const me = this.bot.entity.position
    if (Math.abs(x - me.x) > 32 || Math.abs(z - me.z) > 32 || Math.abs(y - me.y) > 24) return
    this.budget--
    s.send(spawnEffect(EFFECTS[effect][0], x - o.x, y - o.y, z - o.z))
  }

  /** Как animateTick в Minecraft: проверяем случайные блоки вокруг игрока. */
  tick () {
    const s = this.s
    if (!s.ready || s.loading || !s.exts.has('CustomParticles')) return
    this.budget = 40 // отдельный запас для предметов, чтобы факелы и лава их не вытесняли
    for (const id of s.ents.keys()) {
      const e = this.bot.entities[id]
      if (e?.name === 'item') this.spawn('drop', e.position.x, e.position.y + 0.4, e.position.z)
    }
    this.budget = 40
    const me = this.bot.entity.position.floored(); const world = this.bot.world
    const rnd = r => Math.floor(Math.random() * (2 * r + 1)) - r
    let motes = 0
    for (let i = 0; i < 1500; i++) {
      const p = me.offset(rnd(10), rnd(6), rnd(10))
      const id = world.getBlockStateId(p)
      const a = this.ambient.get(id)
      if (a) {
        if (Math.random() < a[1]) this.spawn(a[0], p.x + a[2], p.y + a[3], p.z + a[4])
      } else if (id === 0 && motes < 12 &&
          (world.getBlockStateId(p.offset(0, -1, 0)) === this.bedrock || world.getBlockStateId(p.offset(0, -3, 0)) === this.bedrock)) {
        motes++ // серая дымка над бедроком
        this.spawn('void', p.x + Math.random(), p.y + Math.random(), p.z + Math.random())
      }
    }
  }
}

module.exports = { Fx, velocityPacket, maxHeight, defineEffect, spawnEffect }