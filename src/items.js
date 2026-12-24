'use strict'
/* Инвентарь Paper: крафт, вторая рука, броня, прочность. Все функции получают сессию. */

const OFFHAND = 45
const ARMOR = [[/_helmet$/, 'head'], [/(_chestplate$|^elytra$)/, 'torso'], [/_leggings$/, 'legs'], [/_boots$/, 'feet']]
const armorPlace = name => ARMOR.find(([re]) => re.test(name || ''))?.[1] || null

/** "diamond_pickaxe x1 1500/1561" */
function describe (item) {
  if (!item) return 'empty'
  const max = item.maxDurability
  const dur = max ? ` ${Math.max(0, max - (item.durabilityUsed || 0))}/${max}` : ''
  return `${item.name} x${item.count}${dur}`
}

/**
 * Действия с инвентарём идут в общей очереди с dig/place.
 * swapping не даёт onHeld в это время перекладывать предметы.
 */
function queue (s, label, fn) {
  s.work = s.work.then(async () => {
    if (s.closed) return
    s.swapping = true
    let timer
    try {
      await Promise.race([
        fn(),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 20000) })
      ])
    } catch (e) {
      console.error(`[${s.name}] ${label}:`, e.stack || e.message)
      s.sendChat(`&c${label}: failed`)
      try { if (s.bot.currentWindow) s.bot.closeWindow(s.bot.currentWindow) } catch {}
    } finally {
      clearTimeout(timer)
      s.swapping = false
      s.held = null
      if (!s.closed && s.ready) { s.syncHotbar(true); s.syncInventory() }
    }
  }).catch(() => {})
}

/** !craft item_name [сколько штук] */
function craft (s, args) {
  const name = String(args[0] || '').toLowerCase().replace(/^minecraft:/, '')
  const want = args[1] === undefined ? 1 : Number(args[1])
  if (!name || !Number.isInteger(want) || want < 1 || want > 576) return s.sendChat('&e!craft item_name [1-576]')
  const data = s.br.mcData
  const item = data.itemsByName[name]
  if (!item) return s.sendChat(`&cUnknown item: ${name}`)

  queue(s, 'craft', async () => {
    const bot = s.bot
    const table = bot.findBlock({ matching: data.blocksByName.crafting_table.id, maxDistance: 4 })
    const recipe = bot.recipesFor(item.id, null, want, table)[0]
    if (!recipe) {
      const all = bot.recipesAll(item.id, null, true)
      if (!all.length) return s.sendChat(`&c${name}: no crafting recipe`)
      if (!table && all.every(r => r.requiresTable)) return s.sendChat('&cNeed a crafting table nearby (within 4 blocks)')
      // из всех вариантов рецепта берём тот, где не хватает меньше всего (при равенстве - дубовый)
      const lack = r => r.delta
        .map(d => ({ name: data.items[d.id].name, n: -d.count * Math.ceil(want / r.result.count) - bot.inventory.count(d.id, d.metadata) }))
        .filter(m => m.n > 0)
      const score = list => list.reduce((sum, m) => sum + m.n - (m.name.startsWith('oak_') ? 0.5 : 0), 0)
      const miss = all.filter(r => table || !r.requiresTable).map(lack).sort((a, b) => score(a) - score(b))[0]
      return s.sendChat(`&cMissing: ${miss.map(m => `${m.name} x${m.n}`).join(', ') || 'resources'}`)
    }
    const times = Math.ceil(want / recipe.result.count)
    await bot.craft(recipe, times, recipe.requiresTable ? table : null)
    s.sendChat(`&aCrafted: ${name} x${times * recipe.result.count}`)
  })
}

/** !off [1-9]: поменять местами вторую руку и слот (по умолчанию выбранный), как F в Minecraft. */
function swapOffhand (s, args) {
  const n = args[0] === undefined ? s.bot.quickBarSlot ?? 0 : Number(args[0]) - 1
  if (!Number.isInteger(n) || n < 0 || n > 8) return s.sendChat('&e!off [1-9]')
  queue(s, 'off', async () => {
    await s.bot.clickWindow(OFFHAND, n, 2) // режим 2: обмен со слотом хотбара
    s.sendChat(`&7[slot ${n + 1}] &f${describe(s.bot.inventory.slots[36 + n])}`)
    s.sendChat(`&7[off] &f${describe(s.bot.inventory.slots[OFFHAND])}`)
  })
}

/** G в ClassiCube: выкинуть один предмет из слота, как Q в Minecraft. */
function dropOne (s, n) {
  queue(s, 'drop', async () => {
    if (!s.bot.inventory.slots[36 + n]) return
    await s.bot.clickWindow(36 + n, 0, 4) // режим 4, кнопка 0: выбросить 1 штуку
  }) // queue потом заново шлёт хотбар, и предмет возвращается в руку клиента
}

/** Надеть броню из выбранного слота. false = в руке не броня. */
function wearHeld (s) {
  const n = s.exts.has('NotifyAction') && s.hotIndex <= 8 ? s.hotIndex : s.bot.quickBarSlot ?? 0
  const item = s.bot.inventory.slots[36 + n]
  const place = armorPlace(item?.name)
  if (!place) return false
  s.usedAt = Date.now() // ClassiCube следом может попытаться поставить блок: не даём
  if (s.wearing) return true
  s.wearing = true
  queue(s, 'armor', async () => {
    try {
      s.bot.setQuickBarSlot(n)
      await s.bot.equip(item, place) // надетая ранее вещь вернётся в этот же слот
      s.sendChat(`&aEquipped: &f${item.name}`)
    } finally { s.wearing = false }
  })
  return true
}

module.exports = { dropOne, describe, craft, swapOffhand, wearHeld, armorPlace, OFFHAND }
