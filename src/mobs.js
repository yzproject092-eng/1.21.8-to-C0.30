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

module.exports = { MOBS, MAX_MOBS_ID, HOSTILE }
