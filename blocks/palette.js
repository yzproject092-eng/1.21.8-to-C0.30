'use strict'
/*
 * Конвертер блоков Minecraft -> ClassiCube. Сопоставляется КАЖДОЕ состояние блока:
 *   1) blocklist.txt (ручные замены, необязательный)
 *   2) имя в .cw + свойства (ось, facing, половина, соединения, lit ...), вариант выбирается по форме
 *   3) тот же тип блока (плита/забор/дверь/...) ближайшего цвета
 *   4) материал ("spruce_wall" -> доски/камень)
 *   5) ближайший по цвету текстуры блок той же формы (terrain.png против текстур Minecraft)
 */
const fs = require('fs')
const path = require('path')
const { readCw, CW_FILE } = require('./cw')

const ROOT = path.join(__dirname, '..')
const GLASS = 20
// в ClassiCube блок - это один параллелепипед, формы ступеньки нет: рисуем полным блоком (STAIRS=slab - плитой)
const FULL_STAIRS = process.env.STAIRS !== 'slab'
const FIXED = { barrier: 85 } // заданные замены (blocklist.txt их перекрывает)
const AIR = /^(air|cave_air|void_air|light|structure_void|moving_piston)$/
const WATER = /^(bubble_column|seagrass|tall_seagrass|kelp|kelp_plant)$/
const OPPOSITE = { north: 's', south: 'n', east: 'w', west: 'e' }
const SAME = { north: 'n', south: 's', east: 'e', west: 'w' }
const AXIS = { y: 'ud', x: 'we', z: 'ns' }
// не годятся как замена "по цвету": предметы, механизмы, служебные блоки
const NO_COLOR = /\(item\)|\(0\.31\)|egg|breaking|missing|light block|command|spawner|tnt|furnace|dispenser|chest|crate|miku|hell|unforgiven|spoiled|red fire|jack|pumpkin|table|jukebox|note block|bookshelf|reactor|stonecutter|beacon|portal|cake|lamp|missile|monster|painting|bee nest|door|sign|fire$/i
const PLANT = /sapling|mushroom$|dandelion|poppy|rose|peony|paeonia|bush|fern|grass$|wheat|cactus flower|sugar cane|vines|cobweb/i
const PLANT_MC = /sapling|propagule|flower|tulip|orchid|allium|bluet|daisy|cornflower|lily_of|poppy|dandelion|lilac|peony|rose|torchflower|pitcher|fern|grass|bush|fungus|mushroom|roots|sprouts|crop|wheat|carrots|potatoes|beetroots|stem$|petals|azalea|dripleaf|wart$|coral|bamboo|sugar_cane|cobweb|vine/
const KINDS = ['wall_hanging_sign', 'hanging_sign', 'wall_sign', 'sign', 'fence_gate', 'fence', 'trapdoor', 'door', 'stairs', 'slab', 'pane', 'bars', 'carpet', 'bed', 'leaves', 'sapling', 'log', 'wood', 'planks', 'wall_torch', 'torch', 'pressure_plate', 'button', 'wall', 'stained_glass', 'concrete_powder', 'concrete', 'terracotta', 'wool', 'ore']

const norm = s => String(s).toLowerCase().replace(/^#+/, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
const kindOf = n => KINDS.find(k => n === k || n.endsWith('_' + k))

/* ---------- цвет ---------- */
function lab (r, g, b) {
  const lin = v => { v /= 255; return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92 }
  const f = v => v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116
  const R = lin(r); const G = lin(g); const B = lin(b)
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047); const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** Средний цвет, разброс яркости и непрозрачная доля квадрата текстуры. */
function stats (png, ox, oy, size, tint) {
  let r = 0; let g = 0; let b = 0; let n = 0; let l = 0; let l2 = 0
  for (let y = oy; y < oy + size; y++) {
    for (let x = ox; x < ox + size; x++) {
      const i = (y * png.width + x) * 4
      if (png.data[i + 3] < 32) continue
      const c = [0, 1, 2].map(k => png.data[i + k] * (tint ? tint[k] / 255 : 1))
      const lum = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
      r += c[0]; g += c[1]; b += c[2]; l += lum; l2 += lum * lum; n++
    }
  }
  if (!n) return null
  return { rgb: [r / n, g / n, b / n].map(Math.round), lab: lab(r / n, g / n, b / n), std: Math.sqrt(Math.max(0, l2 / n - (l / n) ** 2)), cover: n / (size * size) }
}

const dist = (a, b) => !a || !b ? 1000 : Math.hypot(a.lab[0] - b.lab[0], a.lab[1] - b.lab[1], a.lab[2] - b.lab[2]) +
  0.25 * Math.abs(a.std - b.std) + 30 * Math.abs(a.cover - b.cover)

/** Цвета тайлов terrain.png (16 в ряд; номер тайла = ряд*16 + столбец) и текстур Minecraft. */
function loadColors (mcData) {
  try {
    const { PNG } = require('pngjs')
    const read = f => PNG.sync.read(fs.readFileSync(f))
    const atlas = read(process.env.TERRAIN || [ROOT, path.join(ROOT, '..')].map(d => path.join(d, 'terrain.png')).find(fs.existsSync) || path.join(ROOT, 'terrain.png'))
    const t = atlas.width / 16
    const tiles = new Map()
    const tile = i => {
      if (!tiles.has(i)) tiles.set(i, (Math.floor(i / 16) + 1) * t <= atlas.height ? stats(atlas, (i % 16) * t, Math.floor(i / 16) * t, t) : null)
      return tiles.get(i)
    }
    const data = path.join(path.dirname(require.resolve('minecraft-assets/package.json')), 'minecraft-assets', 'data')
    const want = mcData.version.minecraftVersion
    const ver = fs.existsSync(path.join(data, want)) ? want : '1.21.8'
    const dir = path.join(data, ver, 'blocks')
    const table = JSON.parse(fs.readFileSync(path.join(data, ver, 'blocks_textures.json')))
    const list = new Map(table.map(e => [e.name, String(e.texture || '').replace(/^.*\//, '')]))
    const tint = n => /grass_block_top|short_grass|tall_grass|fern|vine|oak_leaves|jungle_leaves|acacia_leaves|mangrove_leaves|sugar_cane|lily_pad/.test(n) ? [145, 189, 89] : /^water/.test(n) ? [63, 118, 228] : null
    const cache = new Map()
    const file = n => {
      if (!cache.has(n)) {
        const f = path.join(dir, n + '.png')
        let s = null
        if (fs.existsSync(f)) { const png = read(f); s = stats(png, 0, 0, png.width, tint(n)) }
        cache.set(n, s)
      }
      return cache.get(n)
    }
    const mc = name => {
      const base = name.replace(/^(waxed_|infested_)/, '')
      const alt = list.get(base) || base
      const side = [base + '_side', base, base + '_front', base + '_top', alt, alt + '_side', base.replace('carpet', 'wool')].map(file).find(Boolean)
      return side && { side, top: file(base + '_top') || side }
    }
    return { tile, mc }
  } catch (e) {
    console.warn(`[blocks] подбор по цвету выключен: ${e.message.split('\n')[0]} (npm i pngjs minecraft-assets, terrain.png в корне проекта)`)
    return null
  }
}

/* ---------- форма ---------- */
/** Заполненность куба 16x16x16 набором боксов [x1,y1,z1,x2,y2,z2] в долях блока. */
function voxels (boxes) {
  const v = new Uint8Array(4096)
  for (const [x1, y1, z1, x2, y2, z2] of boxes) {
    for (let i = 0; i < 4096; i++) {
      const x = ((i & 15) + 0.5) / 16; const z = (((i >> 4) & 15) + 0.5) / 16; const y = ((i >> 8) + 0.5) / 16
      if (x > x1 && x < x2 && y > y1 && y < y2 && z > z1 && z < z2) v[i] = 1
    }
  }
  return v
}
function overlap (a, b) {
  let i = 0; let u = 0
  for (let k = 0; k < 4096; k++) { i += a[k] & b[k]; u += a[k] | b[k] }
  return u ? i / u : 0
}
const boxOf = d => (d.Coords || [0, 0, 0, 16, d.Shape || 16, 16]).map(v => (v > 127 ? v - 256 : v) / 16)
function shapeClass (boxes) {
  if (!boxes.length) return 'none'
  const min = i => Math.min(...boxes.map(b => b[i])); const max = i => Math.max(...boxes.map(b => b[i]))
  const h = Math.min(1, max(4)) - min(1); const wide = (max(3) - min(0)) * (max(5) - min(2))
  if (wide >= 0.7) return h >= 0.85 ? 'cube' : h <= 0.2 ? 'flat' : min(1) >= 0.4 ? 'top' : 'bottom'
  return 'post'
}

/* ---------- индекс .cw ---------- */
/** "Oak Door Top-E" -> base oak_door, half top, dir e. */
function parseName (raw) {
  let s = String(raw); let dir = ''; let half = ''
  s = s.replace(/-(UD|NS|WE|NE|NW|SE|SW|[NSEWDU])$/, (_, d) => { dir = d.toLowerCase(); return '' })
  s = s.replace(/ (Top|Bottom)$/, (_, h) => { half = h.toLowerCase(); return '' })
  return { base: norm(s), dir, half }
}

function buildCwIndex (defs = readCw()) {
  const byId = new Map(); const bases = new Map()
  for (const d of defs) {
    const id = d.ID2 > 0 ? d.ID2 : (d.ID & 255)
    if (!id) continue
    const e = { id, d, name: String(d.Name || ''), ...parseName(d.Name), box: boxOf(d), sprite: d.Shape === 0 }
    e.cls = e.sprite ? 'sprite' : shapeClass([e.box])
    byId.set(id, e)
    if (!bases.has(e.base)) bases.set(e.base, [])
    bases.get(e.base).push(e)
  }
  return { byId, bases }
}

/* ---------- имена ---------- */
/** Возможные имена в .cw для блока Minecraft в данном состоянии (от точного к общему). */
function cwNames (name, p) {
  let n = name.replace(/^(waxed_|infested_)/, '')
  const out = []
  const table = {
    water: p.level === '0' ? 'still_water' : 'water', lava: p.level === '0' ? 'still_lava' : 'lava',
    snow: p.layers === '1' ? 'snow' : p.layers === '8' ? 'snow_block' : 'snow_layer_' + p.layers,
    redstone_wire: (p.power === '0' ? 'off' : 'on') + '_redstone_dust',
    short_grass: 'short_grass', tall_grass: 'grass', hay_block: 'hay_bale', spawner: 'monster_spawner', command_block: 'impulse_command_block',
    repeating_command_block: 'repeating_command_block', fire: 'fire', soul_fire: 'fire', repeater: (p.powered === 'true' ? 'on' : 'off') + '_redstone_repeater',
    stone_bricks: 'stone_bricks', brick_slab: 'brick_slab', grass_block: p.snowy === 'true' ? 'snowy_grass_block' : 'grass_block',
    farmland: p.moisture > 0 ? 'moist_farmland' : 'farmland', wheat: p.age < 3 ? 'small_wheat_crops' : p.age < 6 ? 'wheat_crops' : 'wheat',
    cake: p.bites > 4 ? 'cake_6_bites' : p.bites > 3 ? 'cake_5_bites' : p.bites > 1 ? 'cake_3_bites' : 'cake',
    piston: '', sticky_piston: '', trapped_chest: 'chest' // редстоун-сундук выглядит как обычный
  }
  if (name in table) n = table[name]
  if (p.lit === 'true') out.push('lit_' + n)
  if (p.honey_level === '5') out.push(n + '_with_honey')
  if (n === 'redstone_dust' || /redstone_dust$/.test(n)) {
    const on = ['north', 'east', 'south', 'west'].filter(k => p[k] !== 'none')
    const both = (a, b) => on.includes(a) && on.includes(b)
    const corner = [['south', 'east'], ['south', 'west'], ['north', 'west'], ['north', 'east']].find(c => on.length === 2 && both(...c))
    out.push(!on.length ? n + '_dot' : corner ? `${n}_corner` : both('north', 'south') || (on.length === 1 && /north|south/.test(on[0])) ? n + '_line' : both('east', 'west') || on.length === 1 ? n + '_line' : n)
  }
  out.push(n)
  const b = /^(.+)_block$/.exec(n)
  if (b) out.push('block_of_' + b[1])
  if (/_leaves$|_planks$|_door$/.test(n)) out.push(n.replace('_block', ''))
  return out
}

/** Выбор варианта одного блока под состояние. */
function pickVariant (vars, name, p, vox) {
  let list = vars
  const half = p.half === 'upper' || p.part === 'head' ? 'top' : p.half === 'lower' || p.part === 'foot' ? 'bottom' : ''
  if (half && list.some(e => e.half === half)) list = list.filter(e => e.half === half)
  let dir = ''
  if (p.axis) dir = AXIS[p.axis]
  else if (p.type === 'bottom') dir = 'd'
  else if (p.type === 'top') dir = 'u'
  else if (p.hanging !== undefined) dir = p.hanging === 'true' ? 'u' : 'd'
  else if (p.rotation !== undefined) dir = Math.round(p.rotation / 4) % 2 ? 'ns' : 'we'
  else if (/redstone_wire/.test(name)) {
    const k = ['north', 'east', 'south', 'west'].filter(d => p[d] !== 'none')
    const ns = k.includes('north') ? 'n' : k.includes('south') ? 's' : ''; const we = k.includes('east') ? 'e' : k.includes('west') ? 'w' : ''
    dir = ns && we ? ns + we : ns ? 'ns' : 'we'
  } else if (p.facing) dir = (/_door$|_bed$/.test(name) ? SAME : OPPOSITE)[p.facing] || ({ up: 'u', down: 'd' })[p.facing] || ''
  // двери, заборы, стёкла, люки: точнее всего вариант с самой похожей формой
  const connected = p.north !== undefined && !/redstone_wire/.test(name)
  if (vox && list.length > 1 && (connected || /_door$/.test(name))) {
    let best = list[0]; let score = -1
    for (const e of list) {
      const s = overlap(vox, e.vox ||= voxels([e.box])) + (e.dir === dir ? 0.001 : 0) + (/_single_/.test(e.base) ? 0 : 0.0005)
      if (s > score) { score = s; best = e }
    }
    return best
  }
  return list.find(e => e.dir === dir) || list.find(e => e.dir === 's' || e.dir === 'ud' || e.dir === 'd' || !e.dir) || list[0]
}

function stateProps (b, stateId) {
  const p = {}; let o = stateId - b.minStateId
  for (let i = (b.states || []).length - 1; i >= 0; i--) {
    const s = b.states[i]; const k = o % s.num_values; o = Math.floor(o / s.num_values)
    p[s.name] = s.type === 'bool' ? String(k === 0) : s.values ? String(s.values[k]) : String(k)
  }
  return p
}

/** blocklist.txt: "имя = id" или "имя[facing=north] = id"; строки с # пропускаются. */
function readOverrides () {
  const file = path.join(ROOT, 'blocklist.txt')
  const out = []
  if (!fs.existsSync(file)) return out
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:minecraft:)?([a-z0-9_]+)\s*(?:\[([^\]]*)\])?\s*=\s*(\d+)/.exec(line)
    if (m && m[1] !== 'default') out.push({ name: m[1], props: (m[2] || '').split(',').filter(Boolean).map(s => s.split('=').map(v => v.trim())), id: Number(m[3]) })
  }
  return out
}

function buildStateMap (mcData) {
  const cw = buildCwIndex()
  if (!cw.byId.size) console.warn('[blocks] .cw не найден или пуст! Положите его в корень проекта или задайте BLOCKDEFS')
  const colors = loadColors(mcData)
  const overrides = readOverrides()
  const all = [...cw.byId.values()]
  const tex = (e, i) => (e.d.Textures?.[i] ?? 0) | ((e.d.Textures?.[i + 6] ?? 0) << 8)
  const colorOf = e => colors && (e.color ||= { side: colors.tile(tex(e, 2)), top: colors.tile(tex(e, 0)) })
  const nearest = (mc, list) => {
    let best = null; let score = Infinity
    for (const e of list) {
      const c = colorOf(e)
      const s = mc && c ? dist(mc.side, c.side) + 0.35 * dist(mc.top, c.top) : 1000 + e.id / 1000
      if (s < score) { score = s; best = e }
    }
    return best
  }
  const usable = all.filter(e => !NO_COLOR.test(e.name) && !(e.name[0] === '#' && e.cls === 'cube') && (!e.dir || /^(s|ud|d)$/.test(e.dir)))
  const pools = {
    cube: usable.filter(e => e.cls === 'cube' && e.d.CollideType === 2 && !/fence|pane|bars|dust|fire/i.test(e.name)),
    bottom: usable.filter(e => e.cls === 'bottom' && /slab|snow|farmland|path/i.test(e.name)),
    top: all.filter(e => e.cls === 'top' && /slab/i.test(e.name)),
    flat: usable.filter(e => /carpet|pressure/i.test(e.name)),
    sprite: usable.filter(e => e.sprite && PLANT.test(e.name))
  }
  const byKind = new Map()
  for (const e of all) {
    const k = kindOf(e.base) || (/_fence_/.test(e.base) ? 'fence' : /_pane/.test(e.base) ? 'pane' : null)
    if (!k || /\(item\)|legacy|\(old\)|painting/i.test(e.name)) continue
    if (!byKind.has(k)) byKind.set(k, new Map())
    const m = byKind.get(k); const key = e.base.replace(/_(single_(left|right)|corner|post)$/, '')
    if (!m.has(key)) m.set(key, [])
    m.get(key).push(...(cw.bases.get(e.base) || []).filter(v => !m.get(key).includes(v)))
  }
  // заборы и панели: все формы (пост, угол, одиночные) вместе
  const group = base => all.filter(e => e.base.replace(/_(single_(left|right)|corner|post)$/, '') === base)

  const shapesOf = (b, stateId) => {
    const c = mcData.blockCollisionShapes
    const s = c?.blocks[b.name]
    const id = Array.isArray(s) ? s[stateId - b.minStateId] : s
    return c?.shapes[id] || (b.boundingBox === 'empty' ? [] : [[0, 0, 0, 1, 1, 1]])
  }

  const how = { вручную: 0, имя: 0, тип: 0, материал: 0, цвет: 0, воздух: 0 }
  const report = []
  const max = mcData.blocksArray.reduce((m, b) => Math.max(m, b.maxStateId), 0)
  const map = new Uint16Array(max + 1).fill(1)
  const names = new Map()

  function convert (b, p, stateId) {
    const n = b.name
    const o = overrides.find(o => o.name === n && o.props.every(([k, v]) => p[k] === v))
    if (o) return [o.id, 'вручную']
    if (n in FIXED) return [FIXED[n], 'вручную']
    if (AIR.test(n)) return [0, 'воздух']
    if (WATER.test(n)) return [9, 'имя']
    const shapes = shapesOf(b, stateId)
    const vox = shapes.length && (p.north !== undefined || /_door$/.test(n)) ? voxels(shapes) : null // форма нужна только им
    const variant = list => pickVariant(list, n, p, vox).id
    // блоки с "#" в .cw бывают белыми заглушками: берём, только если цвет похож
    const fits = e => !(e.name[0] === '#' && e.cls === 'cube') || !colors || dist(colors.mc(n)?.side, colorOf(e).side) < 30
    // двойная плита = цельный материал
    const name = p.type === 'double' ? n.replace(/_slab$/, '') : n
    if (p.type !== 'double' || n === 'smooth_stone_slab') {
      const wanted = p.type === 'double' ? ['double_smooth_stone_slab'] : cwNames(name, p)
      for (const key of wanted) {
        const g = p.north !== undefined && /fence$|pane$|bars$/.test(key) ? group(key) : cw.bases.get(key)?.filter(fits)
        if (g?.length) return [variant(g), 'имя']
      }
    }
    const mc = colors?.mc(n)
    const kind = kindOf(n)
    // тот же тип блока ближайшего цвета
    if (kind && p.type !== 'double' && !/^(stairs|wall|wall_torch|torch|ore|log|wood|terracotta)$/.test(kind) && byKind.has(kind)) {
      const groups = [...byKind.get(kind).values()].filter(g => fits(g[0]))
      const best = nearest(mc, groups.map(g => g[0]))
      if (best) return [variant(groups.find(g => g[0] === best)), 'тип']
    }
    if (/^(log|wood)$/.test(kind || '') && byKind.has(kind)) {
      const groups = [...byKind.get(kind).values()]
      const best = nearest(mc, groups.map(g => g.find(e => e.dir === 'ud') || g[0]))
      return [variant(groups.find(g => g.includes(best))), 'тип']
    }
    // материал: ступени, стены, калитки, люки
    const m = /^(.+?)_(stairs|slab|wall|fence_gate|fence|trapdoor)$/.exec(name)
    if (m || p.type === 'double') {
      const base = m ? m[1] : name
      const stems = [base, base + '_planks', base + 's', base + '_block', 'block_of_' + base]
      const half = m && (m[2] === 'stairs' ? p.half : m[2] === 'trapdoor' && p.open === 'false' ? p.half : null)
      if (half) {
        const slabs = stems.map(s => cw.bases.get(s.replace(/_(planks|block)$/, '').replace(/bricks$/, 'brick') + '_slab')).find(Boolean)
        const e = slabs?.find(e => e.dir === (half === 'top' ? 'u' : 'd'))
        if (e && !(m[2] === 'stairs' && (half === 'top' || FULL_STAIRS))) return [e.id, 'материал']
      }
      const full = stems.map(s => cw.bases.get(s)?.find(e => e.cls === 'cube' && fits(e))).find(Boolean)
      if (full && m?.[2] !== 'slab') return [full.id, 'материал']
    }
    if (!shapes.length) {
      if (!PLANT_MC.test(n)) return [0, 'воздух']
      const flower = /flower|tulip|orchid|allium|bluet|daisy|lily_of|poppy|dandelion|lilac|peony|rose/.test(n)
      const e = nearest(mc, flower ? pools.sprite.filter(v => /dandelion|poppy|rose|peony|paeonia/i.test(v.name)) : pools.sprite)
      return e ? [e.id, 'цвет'] : [0, 'воздух']
    }
    let cls = shapeClass(shapes)
    if (cls === 'post' || !pools[cls]?.length || (FULL_STAIRS && kind === 'stairs')) cls = 'cube'
    // доски и шерсть не подставляем вместо камня и земли, если есть что-то другое
    const soft = /planks|wool|carpet/i
    const e = nearest(mc, soft.test(n) ? pools[cls] : pools[cls].filter(v => !soft.test(v.name)).concat(cls === 'flat' ? pools[cls] : []))
    return e ? [e.id, 'цвет'] : [1, 'цвет']
  }

  for (const b of mcData.blocksArray) {
    for (let s = b.minStateId; s <= b.maxStateId; s++) {
      const [id, way] = convert(b, stateProps(b, s), s)
      map[s] = id
      if (s === b.defaultState) {
        names.set(b.name, id); how[way]++
        report.push(`${b.name} = ${id}   # ${cw.byId.get(id)?.name || 'воздух'} (${way})`)
      }
    }
  }
  // предметы хотбара (diamond_sword, stick ...)
  for (const e of all) if (!names.has(e.base) && mcData.itemsByName?.[e.base]) names.set(e.base, e.id)

  // для клиентов без ExtendedBlocks: id > 255 -> похожий из 1..255; и проходимость для unstick
  const low = new Uint16Array(768).map((_, i) => i < 256 ? i : 1)
  const solid = new Uint8Array(768).fill(1); solid[0] = 0
  const lowIds = new Set(all.filter(e => e.id < 256).map(e => e.id))
  for (const e of all) {
    solid[e.id] = e.d.CollideType !== 2 ? 0 : e.box[4] <= 0.5 ? 2 : 1
    if (e.id < 256) continue
    const same = cw.bases.get(e.base).find(v => lowIds.has(v.id))
    const c = colorOf(e)
    const pool = (pools[e.sprite ? 'sprite' : e.cls] || pools.cube).filter(v => v.id < 256)
    low[e.id] = same?.id ?? nearest(c, pool.length ? pool : pools.cube.filter(v => v.id < 256))?.id ?? 1
  }

  map.defs = new Map(all.map(e => [e.id, e.d]))
  map.names = names
  map.low = low
  map.solid = solid
  addCustom(mcData, map)
  // спрайты предметов из .cw: "Diamond Sword (item)" -> diamond_sword
  map.items = new Map()
  for (const e of all) {
    const key = e.base.replace(/_item$/, '')
    if (mcData.itemsByName?.[key] && (e.base !== key || !map.items.has(key))) map.items.set(key, e.id)
  }
  // цвет блока для частиц: тайл terrain.png того, что видит клиент; иначе текстура Minecraft
  map.color = (stateId, name) => {
    const d = map.defs.get(map[stateId])
    const side = d && colors?.tile((d.Textures?.[2] ?? 0) | ((d.Textures?.[8] ?? 0) << 8))
    return side?.rgb || colors?.mc(name)?.side.rgb || [130, 130, 130]
  }
  map.classic = classicMap(map)
  console.log(`[blocks] ${CW_FILE}: определений ${all.length}; блоки: ${Object.entries(how).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  if (process.env.MAP_REPORT) fs.writeFileSync(path.join(ROOT, 'blockmap-report.txt'), report.join('\n') + '\n')
  return map

  /* ---- клиенты без CPE (оригинальные c0.28-c0.30): знают только блоки 0..49 ---- */
  function classicMap (full) {
    // официальные замены CPE CustomBlocks для 50..65 (верёвка -> воздух, чтобы не мешала)
    const CPE_FALLBACK = [44, 0, 12, 0, 10, 33, 25, 3, 29, 28, 20, 42, 49, 36, 5, 1]
    const cubes = all.filter(e => e.id <= 49 && e.cls === 'cube' && e.d.CollideType === 2 && e.id !== 7 && e.id !== 46)
    const cache = new Map()
    const down = id => {
      if (id <= 49) return id
      if (id <= 65) return CPE_FALLBACK[id - 50]
      if (cache.has(id)) return cache.get(id)
      const d = full.defs.get(id)
      const box = boxOf(d)
      let out
      if (d.CollideType === 1) out = /lava/i.test(d.Name) ? 11 : 9
      else if (d.Shape === 0) out = /sapling/i.test(d.Name) ? 6 : /mushroom|fungus/i.test(d.Name) ? 39 : 37
      else if (d.CollideType !== 2 || box[4] - box[1] <= 0.25) out = 0
      else if (box[4] <= 0.5 && shapeClass([box]) === 'bottom') out = 44
      else out = nearest(colorOf({ id, d }), cubes)?.id ?? 1
      cache.set(id, out)
      return out
    }
    const out = full.map(down)
    for (const b of mcData.blocksArray) {
      if (!/_(door|trapdoor|fence_gate)$/.test(b.name)) continue
      for (let s = b.minStateId; s <= b.maxStateId; s++) if (stateProps(b, s).open === 'true') out[s] = 0 // открытое не должно мешать пройти
    }
    out.names = new Map([...full.names].map(([n, id]) => [n, mcData.blocksByName[n] || id <= 49 ? down(id) : GLASS])) // предмет -> стекло
    out.low = full.low
    out.solid = full.solid
    out.defs = full.defs
    return out
  }
}

/* ---- свои блоки: копии определений из .cw в свободных id, с другой формой/коллизией ---- */
function addCustom (mcData, map) {
  const CLIMB = 7 // CollideType ClassiCube: можно лазить, как по верёвке
  let next = 767
  const clone = (baseId, patch) => {
    const d = map.defs.get(baseId)
    if (!d) return null
    while (map.defs.has(next)) next--
    const id = next--
    const n = { ...d, ...patch }
    map.defs.set(id, n)
    map.low[id] = baseId < 256 ? baseId : map.low[baseId] // клиент без ExtendedBlocks увидит оригинал
    map.solid[id] = n.CollideType === 2 ? 1 : 0
    return id
  }
  const assign = (b, pick) => {
    for (let s = b.minStateId; s <= b.maxStateId; s++) {
      const id = pick(stateProps(b, s))
      if (id == null) continue
      map[s] = id
      if (s === b.defaultState) map.names.set(b.name, id)
    }
  }

  // 428 и 136 - номера ТЕКСТУР в terrain.png, а не блоков
  const custom = (tex, low, patch) => {
    while (map.defs.has(next)) next--
    const id = next--
    // Textures: 6 младших байт номера, затем 6 старших
    const Textures = [...Array(6).fill(tex & 255), ...Array(6).fill(tex >> 8)]
    const d = { Speed: 1, TransmitsLight: 1, WalkSound: 2, FullBright: 0, BlockDraw: 1, Fog: [0, 0, 0, 0], Textures, ...patch }
    map.defs.set(id, d)
    map.low[id] = low
    map.solid[id] = d.CollideType === 2 ? 1 : 0
    return id
  }
  // лиана: плоскость 1/16 у той стены (или потолка), где она висит; без стороны - посередине блока
  const vine = (side, Coords) => custom(428, 18, { Name: 'Vine ' + side, CollideType: CLIMB, Shape: 16, Coords })
  const vines = {
    north: vine('north', [0, 0, 0, 16, 16, 1]), south: vine('south', [0, 0, 15, 16, 16, 16]),
    west: vine('west', [0, 0, 0, 1, 16, 16]), east: vine('east', [15, 0, 0, 16, 16, 16]),
    up: vine('up', [0, 15, 0, 16, 16, 16]), middle: vine('middle', [0, 0, 8, 16, 16, 9])
  }
  const vineSide = p => ['north', 'south', 'west', 'east', 'up'].find(k => String(p[k]) === 'true') || 'middle'
  const lily = custom(136, 25, { Name: 'Lily pad', CollideType: 2, Shape: 1, Coords: [0, 0, 0, 16, 1, 16] })

  // лестница на стене: тонкая панель на той стороне, где она висит
  const PANEL = { north: [0, 0, 14, 16, 16, 16], south: [0, 0, 0, 16, 16, 2], west: [14, 0, 0, 16, 16, 16], east: [0, 0, 0, 2, 16, 16] }
  const ladderBase = mcData.blocksByName.ladder && map[mcData.blocksByName.ladder.defaultState]
  const ladders = {}
  for (const [side, Coords] of Object.entries(PANEL)) {
    ladders[side] = clone(ladderBase, { Name: 'Ladder ' + side, CollideType: CLIMB, Shape: 16, BlockDraw: 1, TransmitsLight: 1, Coords })
  }

  for (const b of mcData.blocksArray) {
    if (/(^|_)vines?(_plant)?$/.test(b.name)) assign(b, p => vines[vineSide(p)])
    else if (b.name === 'lily_pad') assign(b, () => lily)
    else if (b.name === 'ladder') assign(b, p => ladders[p.facing])
  }
}

module.exports = { GLASS, norm, parseName, buildCwIndex, stateProps, buildStateMap }