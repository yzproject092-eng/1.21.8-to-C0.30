'use strict'
/*
 * CPE (Classic Protocol Extension): согласование расширений и пакеты.
 *
 * Всё, что относится к CPE, живёт здесь. Ядро протокола (ident, level, spawn,
 * teleport, setBlock, chat, kick) осталось в protocol.js.
 *
 * Список расширений: https://minecraft.wiki/w/Minecraft_Wiki:Projects/wiki.vg_merge/Classic_Protocol_Extension
 */
const { str64, readStr, pkt, SX, SZ } = require('./protocol')

/*
 * Что мы умеем. Версия — максимальная поддерживаемая; клиент отвечает своей,
 * итоговая версия = min(наша, клиентская).
 *
 * name                  ver  что даёт мосту
 * SetHotbar             1    хотбар Paper -> Classic
 * EnvMapAspect          2    URL текстурпака, в v2 до 128 символов
 * EnvMapAppearance      1    старый способ задать текстурпак и блоки краёв
 * ExtPlayerList         2    TAB со списком игроков и пингом
 * EnvWeatherType        1    дождь/гроза
 * MessageTypes          1    статусбар над хотбаром (type 100)
 * ChangeModel           1    модели мобов
 * CustomBlocks          1    свои id блоков
 * BlockDefinitions      1    описание блоков (текстуры, коллизии)
 * BlockDefinitionsExt   2    координаты куба и расширенные параметры
 * ExtendedTextures      1    16-битные индексы текстур
 */
const EXTENSIONS = [
  ['SetHotbar', 1],
  ['HeldBlock', 1],
  ['InventoryOrder', 1],
  ['NotifyAction', 2],
  ['EnvMapAspect', 2],
  ['EnvMapAppearance', 1],
  ['ExtPlayerList', 2],
  ['EnvWeatherType', 1],
  ['MessageTypes', 1],
  ['TextColors', 1],
  ['BulkBlockUpdate', 1],
  ['HackControl', 1],
  ['ChangeModel', 1],
  ['PlayerClick', 1],
  ['CustomBlocks', 1],
  ['BlockDefinitions', 1],
  ['BlockDefinitionsExt', 2],
  ['ExtendedTextures', 1],
  ['ExtendedBlocks', 1],
  ['EnvColors', 1],
  ['VelocityControl', 1],
  ['CustomParticles', 1],
  ['ExtEntityTeleport', 1],
  ['TwoWayPing', 1]
]
const OUR_EXTS = EXTENSIONS

/* ------------------------- согласование ------------------------- */

const extInfo = (app, n) => Buffer.concat([Buffer.from([0x10]), str64(app), Buffer.from([n >> 8, n & 255])])
const extEntry = (name, ver) => {
  const v = Buffer.alloc(4)
  v.writeInt32BE(ver)
  return Buffer.concat([Buffer.from([0x11]), str64(name), v])
}

/** Сервер -> клиент: ExtInfo + ExtEntry по всем нашим расширениям. */
function sendHandshake (session, app = 'PaperBridge') {
  session.send(extInfo(app, OUR_EXTS.length))
  for (const [name, ver] of OUR_EXTS) session.send(extEntry(name, ver))
}

/** ExtInfo клиента: сколько ExtEntry он сейчас пришлёт. */
const readExtInfoCount = p => p.readInt16BE(65)

/** ExtEntry клиента: имя + версия. */
const readExtEntry = p => ({ name: readStr(p, 1), version: p.readInt32BE(65) })

/** Поддерживает ли клиент расширение (после согласования). */
const supports = (session, name) => !!session.exts?.has(name)

/** Согласованная версия расширения (0 = не поддерживается). */
const versionOf = (session, name) => Number(session.exts?.get?.(name)) || 0

/**
 * PlayerClick 0x22 (клиент -> сервер).
 * button: 0 левая, 1 правая, 2 средняя; pressed: нажатие, а не отпускание.
 * targetId = 255, если клик не по сущности; face = 255, если не по блоку.
 */
function readPlayerClick (p) {
  return {
    button: p[1],
    pressed: p[2] === 0, // клиент пишет !pressed
    yaw: p.readUInt16BE(3) * 360 / 65536,
    pitch: p.readUInt16BE(5) * 360 / 65536,
    targetId: p[7],
    x: p.readUInt16BE(8),
    y: p.readUInt16BE(10),
    z: p.readUInt16BE(12),
    face: p[14]
  }
}

/* ------------------------- пакеты CPE ------------------------- */

/** Уровень поддержки CustomBlocks (0x13). Клиент отвечает тем же пакетом. */
const customBlocksLevel = (level = 1) => Buffer.from([0x13, level & 255])

/** DefineBlock 0x23 / DefineBlockExt 0x25 (+16-битные текстуры при ExtendedTextures). */
function defineBlock (id, d, ext, xt, wide) {
  if (d.Shape === 0) ext = false // спрайты (цветы, факелы) задаются только обычным DefineBlock
  const T = d.Textures || []
  const tex = (...is) => Buffer.concat(is.map(i => {
    const v = ((T[i] ?? 0) & 255) | (((T[i + 6] ?? 0) & 255) << 8)
    return xt ? Buffer.from([v >> 8, v & 255]) : Buffer.from([v & 255])
  }))
  const sp = Math.max(0, Math.min(255, Math.round(64 * Math.log2(d.Speed || 1) + 128)))
  const C = d.Coords || [0, 0, 0, 16, 16, 16]
  const F = d.Fog || [0, 0, 0, 0]
  const b = x => Buffer.from(x.map(v => v & 255))
  return Buffer.concat([
    b(wide ? [ext ? 0x25 : 0x23, id >> 8, id] : [ext ? 0x25 : 0x23, id]), str64(d.Name || ('block' + id)), b([d.CollideType, sp]),
    ext ? tex(0, 2, 3, 4, 5, 1) : tex(0, 2, 1),
    b([d.TransmitsLight ? 1 : 0, d.WalkSound, d.FullBright || 0]), // байт яркости передаётся как есть
    ext ? b(C) : b([d.Shape]), b([d.BlockDraw, ...F])
  ])
}

/** EnvSetMapUrl 0x28: v1 — 64 символа, v2 — 128 (две части по 64). */
function mapUrl (url, version = 1) {
  const size = version >= 2 ? 128 : 64
  const b = Buffer.alloc(1 + size, 0x20)
  b[0] = 0x28
  b.write(String(url).replace(/[^\x20-\x7e]/g, '?').slice(0, size), 1, 'latin1')
  return b
}

/** Старый EnvMapAppearance 0x1E: url, side=7, edge=8, sideLevel=0. */
function mapAppearance (url, version = 1) {
  const v2 = version >= 2
  const b = Buffer.alloc(v2 ? 73 : 69)
  b[0] = 0x1e
  b.write(String(url).replace(/[^\x20-\x7e]/g, '?').slice(0, 64), 1, 'latin1')
  b[65] = 7 // sides
  b[66] = 8 // edges
  b.writeInt16BE(0, 67) // side level
  if (v2) { b.writeInt16BE(0, 69); b.writeInt16BE(0, 71) } // clouds height, view distance
  return b
}

/**
 * EnvSetColor 0x19: sky/cloud/fog/light.
 * variable: 0 sky, 1 cloud, 2 fog, 3 shadow, 4 sun, 5 skybox, 6 lava, 7 lamp.
 * r/g/b = -1 сбрасывает в значение по умолчанию.
 */
function envColor (variable, r, g, b) {
  const out = Buffer.alloc(8)
  out[0] = 0x19
  out[1] = variable & 255
  out.writeInt16BE(r, 2)
  out.writeInt16BE(g, 4)
  out.writeInt16BE(b, 6)
  return out
}

/**
 * SetMapEnvProperty 0x29: облака, скорость погоды, дальность прорисовки и т.п.
 * property: 0 sides, 1 edge, 2 sideLevel, 3 cloudsHeight, 4 maxViewDist,
 *           5 cloudsSpeed, 6 weatherSpeed, 7 weatherFade, 8 expFog,
 *           9 sidesOffset, 10 skyboxHorSpeed, 11 skyboxVerSpeed.
 */
function envMapProperty (property, value) {
  const out = Buffer.alloc(6)
  out[0] = 0x29
  out[1] = property & 255
  out.writeInt32BE(Math.round(value), 2)
  return out
}

/** EnvWeatherType 0x1F: 0 ясно, 1 дождь. */
const weather = w => Buffer.from([0x1f, w & 255])

/**
 * SetTextColor 0x27: переопределяет цветовой код &0..&f (и другие символы).
 * code — байт символа (например, 'a'.charCodeAt(0)).
 */
function textColor (code, r, g, b, a = 255) {
  return Buffer.from([0x27, r & 255, g & 255, b & 255, a & 255, code & 255])
}

/**
 * HackControl 0x20: что клиенту разрешено (noclip/speed/fly/...).
 * jumpHeight — в блоках; 0 или отрицательное = сбросить на дефолт клиента.
 */
function hackControl (opts = {}) {
  const b = Buffer.alloc(8)
  b[0] = 0x20
  b[1] = opts.fly ? 1 : 0
  b[2] = opts.noclip ? 1 : 0
  b[3] = opts.speed ? 1 : 0
  b[4] = opts.respawn === false ? 0 : 1
  b[5] = opts.thirdPerson === false ? 0 : 1
  const jh = Number(opts.jumpHeight)
  b.writeUInt16BE(jh > 0 ? Math.min(65534, Math.round(jh * 32)) : 0xffff, 6)
  return b
}

/**
 * BulkBlockUpdate 0x26: до 256 изменений блоков одним пакетом.
 * changes: [{ x, y, z, block }] или [{ index, block }].
 * index = (y * SZ + z) * SX + x — тот же порядок, что в уровне.
 */
function bulkBlockUpdate (changes, wide) {
  const n = Math.min(256, changes.length)
  if (n <= 0) return null
  const out = Buffer.alloc(1 + 1 + 256 * 4 + 256 + (wide ? 64 : 0))
  out[0] = 0x26
  out[1] = n - 1
  for (let i = 0; i < n; i++) {
    const c = changes[i]
    const index = Number.isInteger(c.index) ? c.index : (c.y * SZ + c.z) * SX + c.x
    out.writeInt32BE(index, 2 + i * 4)
  }
  const blockOff = 2 + 256 * 4
  for (let i = 0; i < n; i++) {
    out[blockOff + i] = changes[i].block & 255
    if (wide) out[blockOff + 256 + (i >> 2)] |= ((changes[i].block >> 8) & 3) << ((i & 3) * 2)
  }
  return out
}

/** Message 0x0D с типом CPE: 100 — надпись над хотбаром. */
const message = (text, type = 0) => pkt(0x0d, 66, b => {
  b[1] = type & 255
  str64(text).copy(b, 2)
})

/** ExtAddPlayerName 0x16: запись в TAB. */
const tabAdd = (id, name, list, group = 'Players', rank = 0) => {
  const b = Buffer.alloc(3)
  b[0] = 0x16
  b.writeInt16BE(id, 1)
  return Buffer.concat([b, str64(name), str64(list), str64(group), Buffer.from([rank & 255])])
}

/** ExtRemovePlayerName 0x18. */
const tabRemove = id => {
  const b = Buffer.alloc(3)
  b[0] = 0x18
  b.writeInt16BE(id, 1)
  return b
}

/** ExtAddEntity2 0x21: сущность без записи в TAB (мобы без имени, игроки с именем). */
const spawnEntity = (id, x, y, z, yaw, name = '') => Buffer.concat([
  Buffer.from([0x21, id & 255]), str64(name), str64(name),
  pkt(0, 8, b => {
    b.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(x * 32))), 0)
    b.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(y * 32))), 2)
    b.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(z * 32))), 4)
    b[6] = yaw
    b[7] = 0
  })
])

/** ChangeModel 0x1D. */
const model = (id, name) => Buffer.concat([Buffer.from([0x1d, id & 255]), str64(name)])

/** SetHotbar 0x2D. */
const hotbar = (block, index, wide) => Buffer.from(wide ? [0x2d, block >> 8, block & 255, index] : [0x2d, block & 255, index])

/** InventoryOrder 0x2C: место блока в меню блоков (клавиша B), 0 = спрятать. */
const inventoryOrder = (block, order, wide) => Buffer.from(wide
  ? [0x2c, block >> 8, block & 255, order >> 8, order & 255]
  : [0x2c, block & 255, order & 255])

/** HoldThis 0x14: какой блок держит игрок. */
const holdThis = (block, canChange) => Buffer.from([0x14, block & 255, canChange ? 1 : 0])

/** SetSpawnpoint 0x2E: y в протоколе — глаза, клиент сам вычитает 51/32. */
function setSpawnpoint (x, feetY, z, yaw, pitch) {
  const b = Buffer.alloc(9)
  b[0] = 0x2e
  b.writeInt16BE(Math.round(x * 32), 1)
  b.writeInt16BE(Math.round(feetY * 32) + 51, 3)
  b.writeInt16BE(Math.round(z * 32), 5)
  b[7] = yaw & 255
  b[8] = pitch & 255
  return b
}

/** SetBlockPermission 0x1C: можно ли ставить/ломать конкретный блок. */
const blockPermission = (block, canPlace, canDelete) => Buffer.from([
  0x1c, block & 255, canPlace ? 1 : 0, canDelete ? 1 : 0
])

/** ClickDistance 0x12: дальность клика в блоках (в протоколе — 1/32). */
function reach (blocks) {
  const b = Buffer.alloc(3)
  b[0] = 0x12
  b.writeUInt16BE(Math.max(0, Math.min(65535, Math.round(blocks * 32))), 1)
  return b
}

/** TwoWayPing 0x2B: замер задержки. */
function twoWayPing (id, serverToClient = true) {
  const b = Buffer.alloc(4)
  b[0] = 0x2b
  b[1] = serverToClient ? 1 : 0
  b.writeUInt16BE(id & 0xffff, 2)
  return b
}

/** NotifyAction 0x39: сообщить клиенту о действии (сохранение, респавн, смена пака). */
function notifyAction (action, value = 0) {
  const b = Buffer.alloc(5)
  b[0] = 0x39
  b.writeUInt16BE(action, 1)
  b.writeUInt16BE(value, 3)
  return b
}

module.exports = {
  EXTENSIONS,
  OUR_EXTS,
  sendHandshake,
  readExtInfoCount,
  readExtEntry,
  readPlayerClick,
  supports,
  versionOf,
  // пакеты
  customBlocksLevel,
  defineBlock,
  mapUrl,
  mapAppearance,
  envColor,
  envMapProperty,
  weather,
  textColor,
  hackControl,
  bulkBlockUpdate,
  message,
  tabAdd,
  tabRemove,
  spawnEntity,
  model,
  hotbar,
  inventoryOrder,
  holdThis,
  setSpawnpoint,
  blockPermission,
  reach,
  twoWayPing,
  notifyAction
}