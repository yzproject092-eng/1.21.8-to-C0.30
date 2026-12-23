'use strict'
/* HUD Paper -> ClassiCube: сайдбар, TAB, боссбар, титры, actionbar, небо по времени суток. */
const CPE = require('./cpe')
const { ruToLatin } = require('./text/ru')

// строки справа сверху вниз: три сверху (1,2,3) и три снизу (13,12,11)
const SIDE = [1, 2, 3, 13, 12, 11]
const BOSS_COLOR = { pink: '&d', blue: '&9', red: '&c', green: '&a', yellow: '&e', purple: '&5', white: '&f' }

/** §-коды -> &-коды Classic (цвета 0-f), остальное оформление убирается. */
function classicText (s) {
  return ruToLatin(String(s ?? ''))
    .replace(/§#[0-9a-f]{6}/gi, '')
    .replace(/§([0-9a-f])/gi, '&$1').replace(/§r/gi, '&f').replace(/§./g, '')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/(&[0-9a-f])+\s*$/i, '').slice(0, 64)
}

class Hud {
  constructor (session) {
    this.s = session
    this.bot = session.bot
    this.sent = new Map() // тип сообщения -> последний текст
    this.tabSent = new Map() // id в TAB -> отправленная запись
    this.ids = new Map() // ник -> id в TAB (0..199)
    this.blank = new Set() // строки и таблицы без цифр справа
    this.tick = 0
    this.titleUntil = 0
    const bot = this.bot
    const Chat = require('prismarine-chat')(bot.registry)
    this.text = c => { try { return classicText(c?.toMotd ? c.toMotd() : Chat.fromNotch(c).toMotd()) } catch { return '' } }

    const c = bot._client
    c.on('scoreboard_objective', p => { if (p.number_format === 0) this.blank.add(p.name); else this.blank.delete(p.name) })
    c.on('scoreboard_score', p => { const k = p.scoreName + '\0' + p.itemName; if (p.number_format === 0) this.blank.add(k); else this.blank.delete(k) })
    c.on('set_title_text', p => this.title(101, this.text(p.text)))
    c.on('set_title_subtitle', p => this.title(102, this.text(p.text)))
    c.on('clear_titles', () => { this.titleUntil = 0; this.message(101, '', true); this.message(102, '', true) })
    c.on('action_bar', p => this.actionBar(this.text(p.text)))
    bot.on('actionBar', msg => this.actionBar(this.text(msg)))
    this.timer = setInterval(() => this.update(), 500)
  }

  stop () { clearInterval(this.timer) }
  reset () { this.sent.clear(); this.lastSky = null }

  message (type, text, force) {
    if (!this.s.exts.has('MessageTypes') || (!force && (this.sent.get(type) || '') === text)) return
    this.sent.set(type, text)
    this.s.send(CPE.message(text, type))
  }

  title (type, text) {
    this.titleUntil = Date.now() + 3500
    this.message(type, text, true)
  }

  actionBar (text) {
    this.s.actionUntil = Date.now() + 3000
    this.message(100, text, true)
    this.s.lastStatus = null // после паузы статус HP вернётся
  }

  update () {
    const s = this.s
    if (!s.ready || s.loading) return
    this.tick++
    try {
      this.sidebar()
      this.bossBar()
      s.syncTab()
      s.sendStatus()
      this.sky()
    } catch (e) {
      if (!this.failed) console.warn(`[${s.name}] hud:`, e.stack); this.failed = true
    }
  }

  /* --- сайдбар: заголовок + 5 строк, длинные списки листаются раз в 4 с --- */
  sidebar () {
    const sb = this.bot.scoreboard?.sidebar
    // пока есть боссбар, верхняя строка занята им
    const free = this.bot.bossBars?.length ? SIDE.slice(1) : SIDE
    this.message(free[0], this.s.statusText()) // HP и голод сразу под боссбаром
    const slots = free.slice(1)
    const size = slots.length - 1
    let lines = []
    if (sb) {
      const items = sb.items.slice(0, 15).map(it => {
        const num = this.blank.has(sb.name) || this.blank.has(sb.name + '\0' + it.name) ? '' : ` &c${it.value}`
        return this.text(it.displayName).slice(0, 64 - num.length) + num
      })
      const pages = Math.max(1, Math.ceil(items.length / size))
      const page = Math.floor(this.tick / 8) % pages
      lines = [this.text(sb.title) + (pages > 1 ? ` &7${page + 1}/${pages}` : ''), ...items.slice(page * size, page * size + size)]
    }
    slots.forEach((type, i) => this.message(type, lines[i] || ''))
  }

  /* --- боссбар: полоска из символов в самой верхней строке (справа; по центру сверху в CPE места нет) --- */
  bossBar () {
    const bars = this.bot.bossBars || []
    if (!bars.length) return // строку 1 тогда занимает сайдбар
    const b = bars[Math.floor(this.tick / 6) % bars.length]
    const full = Math.max(0, Math.min(20, Math.round((b.health ?? 0) * 20)))
    const name = this.text(b.title).slice(0, 34)
    this.message(1, `${name} ${BOSS_COLOR[b.color] || '&d'}${'|'.repeat(full)}&8${'|'.repeat(20 - full)}`)
  }

  /* --- TAB: header, все игроки с префиксами команд, footer --- */
  tab (force) {
    const want = new Map()
    const split = c => { const t = c?.toMotd?.() || ''; return t.trim() ? t.split('\n').map(classicText) : [] }
    split(this.bot.tablist?.header).slice(0, 20).forEach((t, i) => want.set(216 + i, { name: '', text: t, rank: i }))
    split(this.bot.tablist?.footer).slice(0, 16).forEach((t, i) => want.set(200 + i, { name: '', text: t, rank: 200 + i }))

    const players = Object.values(this.bot.players).filter(p => p.username && p.listed !== false && p.listed !== 0)
    const online = new Set(players.map(p => p.username))
    for (const n of this.ids.keys()) if (!online.has(n)) this.ids.delete(n)
    for (const p of players) {
      let id = this.ids.get(p.username)
      if (id === undefined) {
        const used = new Set(this.ids.values()); id = 0
        while (used.has(id)) id++
        if (id > 199) continue
        this.ids.set(p.username, id)
      }
      const team = this.bot.teamMap?.[p.username]
      const own = p.displayName?.toString()
      const shown = own && own !== p.username ? p.displayName : team ? team.displayName(p.username) : p.displayName || p.username
      const ping = p.ping > 0 ? ` &7${p.ping}ms` : ''
      want.set(id, { name: p.username, text: this.text(shown).slice(0, 64 - ping.length) + ping, rank: 100 })
    }

    for (const [id, e] of want) {
      const key = `${e.name}\0${e.text}\0${e.rank}`
      if (force || this.tabSent.get(id) !== key) {
        this.tabSent.set(id, key)
        this.s.send(CPE.tabAdd(id, ruToLatin(e.name), e.text, 'Players', e.rank))
      }
    }
    for (const id of this.tabSent.keys()) if (!want.has(id)) { this.s.send(CPE.tabRemove(id)); this.tabSent.delete(id) }
  }

  /* --- небо: день/ночь, Ад и Край (CPE EnvColors) --- */
  sky () {
    if (!this.s.exts.has('EnvColors')) return
    const dim = String(this.bot.game?.dimension || '')
    const t = this.bot.time?.timeOfDay ?? 6000
    let k = t < 12000 ? 1 : t < 13800 ? 1 - (t - 12000) / 1800 : t < 22200 ? 0 : (t - 22200) / 1800
    k = Math.round(k * 10) / 10 // ступенями, чтобы клиент не пересчитывал свет постоянно
    const key = dim.includes('nether') ? 'nether' : dim.includes('end') ? 'end' : String(k)
    if (key === this.lastSky) return
    this.lastSky = key
    // [небо, облака, туман, тень, солнце]
    const day = [[153, 204, 255], [255, 255, 255], [220, 235, 255], [155, 155, 155], [255, 255, 255]]
    const night = [[8, 10, 24], [30, 32, 48], [12, 14, 28], [50, 52, 75], [95, 100, 140]]
    const colors = key === 'nether' ? [[50, 8, 8], [50, 8, 8], [60, 12, 8], [120, 85, 80], [170, 120, 110]]
      : key === 'end' ? [[20, 14, 28], [20, 14, 28], [30, 22, 40], [110, 105, 125], [160, 150, 175]]
        : day.map((c, i) => c.map((v, j) => Math.round(night[i][j] + (v - night[i][j]) * k)))
    colors.forEach((c, i) => this.s.send(CPE.envColor(i, ...c)))
  }
}

module.exports = { Hud, classicText }