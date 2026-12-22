'use strict'

// Мобы Paper -> модели ClassiCube (humanoid, chicken, creeper, pig, sheep, skeleton, spider, zombie, giant, ...).
// Чего нет в таблице - не показывается. Правьте под себя.
const MOBS = {
  sheep: 'sheep', pig: 'pig', cow: 'pig', mooshroom: 'pig', chicken: 'chicken', creeper: 'creeper',
  skeleton: 'skeleton', stray: 'skeleton', bogged: 'skeleton', wither_skeleton: 'skeleton',
  zombie: 'zombie', husk: 'zombie', drowned: 'zombie', zombie_villager: 'zombie', zombified_piglin: 'zombie',
  spider: 'spider', cave_spider: 'spider', villager: 'humanoid', enderman: 'humanoid', witch: 'humanoid',
  pillager: 'humanoid', vindicator: 'humanoid', iron_golem: 'giant'
}
const MAX_MOBS_ID = 100 // id Classic 0..126: мобам до 100, остальное для игроков

// Враждебные мобы для автообороны (по именам Paper). Игроков не трогаем.
const HOSTILE = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin', 'piglin', 'piglin_brute',
  'skeleton', 'stray', 'bogged', 'wither_skeleton', 'creeper', 'spider', 'cave_spider',
  'witch', 'pillager', 'vindicator', 'evoker', 'ravager', 'slime', 'magma_cube',
  'blaze', 'ghast', 'phantom', 'silverfish', 'endermite', 'guardian', 'elder_guardian',
  'shulker', 'vex', 'breeze', 'hoglin', 'zoglin', 'warden', 'wither'
])

/* Предметы-сущности и снаряды: рисуются маленьким блоком.
 * item - чей вид взять, block - замена, если такого спрайта в .cw нет; gravity - для плавного полёта. */
const OBJECTS = {
  arrow: { item: 'arrow', block: 'oak_planks', scale: 0.35, gravity: 0.05 },
  spectral_arrow: { item: 'spectral_arrow', block: 'gold_block', scale: 0.35, gravity: 0.05 },
  trident: { item: 'trident', block: 'prismarine', scale: 0.45, gravity: 0.05 },
  snowball: { item: 'snowball', block: 'snow_block', scale: 0.25, gravity: 0.03 },
  egg: { item: 'egg', block: 'white_wool', scale: 0.25, gravity: 0.03 },
  ender_pearl: { item: 'ender_pearl', block: 'emerald_block', scale: 0.3, gravity: 0.03 },
  experience_bottle: { item: 'experience_bottle', block: 'lime_wool', scale: 0.3, gravity: 0.07 },
  splash_potion: { item: 'splash_potion', block: 'magenta_wool', scale: 0.3, gravity: 0.05 },
  lingering_potion: { item: 'lingering_potion', block: 'purple_wool', scale: 0.3, gravity: 0.05 },
  potion: { item: 'splash_potion', block: 'magenta_wool', scale: 0.3, gravity: 0.05 },
  fireball: { item: 'fire_charge', block: 'magma_block', scale: 0.8, gravity: 0 },
  small_fireball: { item: 'fire_charge', block: 'magma_block', scale: 0.35, gravity: 0 },
  dragon_fireball: { item: 'fire_charge', block: 'purple_wool', scale: 0.9, gravity: 0 },
  wither_skull: { item: 'wither_skeleton_skull', block: 'coal_block', scale: 0.4, gravity: 0 },
  wind_charge: { item: 'wind_charge', block: 'white_wool', scale: 0.35, gravity: 0 },
  firework_rocket: { item: 'firework_rocket', block: 'red_wool', scale: 0.3, gravity: 0 },
  experience_orb: { item: 'experience_orb', block: 'lime_wool', scale: 0.15, gravity: 0 },
  fishing_bobber: { item: 'fishing_bobber', block: 'red_wool', scale: 0.15, gravity: 0 },
  tnt: { item: 'tnt', block: 'tnt', scale: 1 },
  falling_block: { item: 'sand', block: 'sand', scale: 1 }
}
const objectOf = name => OBJECTS[name] ||
  (/(boat|raft)$/.test(name || '') ? { item: name, block: 'oak_planks', scale: 0.9 }
    : /minecart$/.test(name || '') ? { item: name, block: 'iron_block', scale: 0.8 } : null)
const MAX_OBJECTS = 60 // чтобы ферма не заняла все id мобов

module.exports = { MOBS, MAX_MOBS_ID, HOSTILE, objectOf, MAX_OBJECTS }
