'use strict'
const fs = require('fs')
const zlib = require('zlib')
const { promisify } = require('util')
const { Vec3 } = require('vec3')
const { CFG, TEX_FILE } = require('./config')
const { SX, SY, SZ, EYE, C2S, P, readStr, yawByte } = require('./protocol')
const CPE = require('./cpe')
const { Hud } = require('./hud')
const { Fx, velocityPacket } = require('./fx')
const { computeOrigin, buildLevelRaw, encodeLevel, diffColumn, diffAround } = require('./world')
const { GLASS, parseName } = require('./blocks/palette')
const { MOBS, MAX_MOBS_ID, HOSTILE, objectOf, MAX_OBJECTS } = require('./mobs')
const { ruToLatin } = require('./text/ru')
const { pushOut } = require('./physics')
const { reasonText } = require('./reason')
const { isMppassNone, mppassMatches } = require('./heartbeat')
const { handleChat } = require('./commands')
const items = require('./items')

const gzip = promisify(zlib.gzip)

// Цвета Minecraft для кодов &0..&f (CPE TextColors)
const TEXT_COLORS = {
  0: [0, 0, 0], 1: [0, 0, 170], 2: [0, 170, 0], 3: [0, 170, 170],
  4: [170, 0, 0], 5: [170, 0, 170], 6: [255, 170, 0], 7: [170, 170, 170],
  8: [85, 85, 85], 9: [85, 85, 255], a: [85, 255, 85], b: [85, 255, 255],
  c: [255, 85, 85], d: [255, 85, 255], e: [255, 255, 85], f: [255, 255, 255]
}

/* ------------------------- сессия одного клиента ------------------------- */
class Session {
  constructor (sock, bridge) {
    this.sock = sock
    this.br = bridge
    this.buf = Buffer.alloc(0)
    this.name = null
    this.cpe = false
    this.wide = false // ExtendedBlocks: id блоков по 2 байта
    this.map = bridge.stateMap // таблица блоков этого клиента
    this.extWanted = -1
    this.exts = new Map() // имя расширения -> согласованная версия
    this.bot = null
    this.origin = null
    this.grid = null // копия уровня Classic (для проверки застревания)
    this.ready = false
    this.loading = false
    this.lastReload = 0
    this.ru = !!process.env.RU_DEFAULT // режим набора по-русски ("!ru" / "!en")
    this.hotbar = [] //   что мы последний раз отправили клиенту в хотбар
    this.hotSentAt = [] // когда отправили
    this.hotIndex = 0 //   выбранный слот в ClassiCube (CPE NotifyAction)
    this.held = null //    блок в руке клиента (CPE HeldBlock)
    this.invShown = [] //  блоки, показанные сейчас в меню B
    this.fresh = new Set() // чанки, которые бот получил, а клиент ещё нет
    this.hold = null //       игрок сейчас "парит": {since, shown}
    this.hotTimer = null
    this.lastY = 0
    this.work = Promise.resolve() // очередь действий с блоками
    this.ents = new Map() // entity.id -> classic id
    this.motion = new Map() // entity.id -> отрезок плавного движения
    this.objects = new Set() // entity.id предметов и снарядов
    this.moveTimer = null
    this.peakY = null // высшая точка с последнего касания земли
    this.tab = new Map() //   username -> {id, text} (ExtPlayerList)
    this.lastStatus = ''
    this.weather = -1
    this.lastAttack = 0
    this.defendTimer = null
    this.blockQueue = []
    this.blockTimer = null
    this.chunkQueue = new Set() // чанки "cx,cz", которые надо досверить
    this.chunkTimer = null
    this.digging = null // блок, который копаем сейчас: {pos, cancel}
    this.digSeq = 0 //     номер последнего клика "сломать"
    sock.setNoDelay(true)
    sock.on('data', d => this.onData(d))
    sock.on('close', () => this.close())
    sock.on('error', () => this.close())
    this.pingTimer = setInterval(() => this.send(P.ping()), 5000)
  }

  send (b) { if (!this.sock.destroyed) this.sock.write(b) }

  /** id из таблицы -> id, который понимает этот клиент. */
  wire (id) { return this.wide ? id : this.map.low[id] }

  itemId (name) {
    const b = this.br.mcData.blocksByName[name]
    return b ? this.map[b.defaultState] : this.map.names.get(name)
  }

  setBlock (x, y, z, id) { this.send(P.setBlock(x, y, z, this.wire(id), this.wide)) }

  kick (reason) {
    this.send(P.kick(reason))
    setTimeout(() => this.sock.destroy(), 200)
    this.close()
  }

  close () {
    if (this.closed) return
    this.closed = true
    clearInterval(this.pingTimer)
    clearInterval(this.hotTimer)
    clearInterval(this.defendTimer)
    clearTimeout(this.blockTimer)
    clearInterval(this.chunkTimer)
    clearInterval(this.holdTimer)
    clearInterval(this.moveTimer)
    this.hud?.stop()
    this.fx?.stop()
    try { this.bot?.end() } catch {}
    this.sock.destroy()
  }

  onData (chunk) {
    this.buf = Buffer.concat([this.buf, chunk])
    while (this.buf.length) {
      let size = C2S[this.buf[0]]
      if (!size) return this.kick('Bad packet')
      if (this.wide && (this.buf[0] === 0x05 || this.buf[0] === 0x08)) size++
      if (this.buf.length < size) break
      const p = this.buf.subarray(0, size)
      this.buf = this.buf.subarray(size)
      try { this.handle(p[0], p) } catch (e) { console.error('handle', e) }
    }
  }

  handle (op, p) {
    switch (op) {
      case 0x00: return this.onIdent(p)
      case 0x10: // ExtInfo клиента
        this.extWanted = CPE.readExtInfoCount(p)
        if (this.extWanted === 0) this.start()
        return
      case 0x11: { // ExtEntry клиента: запоминаем имя и версию
        const ext = CPE.readExtEntry(p)
        this.exts.set(ext.name, ext.version)
        if (--this.extWanted === 0) this.start()
        return
      }
      case 0x05: return this.onSetBlock(p)
      case 0x08: return this.onMove(p)
      case 0x0d: return this.onChat(p)
      case 0x22: return this.onPlayerClick(p) // CPE PlayerClick
      case 0x2b: return this.onPing(p) // CPE TwoWayPing
      case 0x39: return this.onNotify(p) // CPE NotifyAction (0x3a с позицией пропускаем)
    }
  }

  onIdent (p) {
    if (this.name) return
    if (p[1] !== 7) return this.kick('Need protocol 7')
    const name = readStr(p, 2).replace(/[^A-Za-z0-9_]/g, '').slice(0, 16)
    if (!name) return this.kick('Bad name')

    // MPPass приходит в том же 64-байтном поле, что и пароль.
    // "none"/"(none)" = клиент зашёл напрямую, без списка серверов.
    const mppass = readStr(p, 66)
    const none = isMppassNone(mppass)
    const verified = mppassMatches(CFG.salt, name, mppass)
    if (CFG.password) {
      if (mppass !== CFG.password && !verified) return this.kick('Wrong password (Mppass)')
    } else if (!none && CFG.verifyMppass && !verified) {
      return this.kick('Invalid Mppass')
    }
    this.mppassLabel = none ? 'none' : verified ? 'ok' : 'accepted'
    this.name = name
    if (p[130] === 0x42) { // клиент знает CPE: сначала согласуем расширения
      this.cpe = true
      CPE.sendHandshake(this)
    } else this.start()
  }

  /* --- подключение бота к Paper --- */
  start () {
    this.wide = this.exts.has('ExtendedBlocks') && this.exts.has('BlockDefinitions') && this.exts.has('CustomBlocks')
    // без своих блоков (оригинальный клиент) - только 0..49
    if (!(this.exts.has('CustomBlocks') && this.exts.has('BlockDefinitions'))) this.map = this.br.stateMap.classic
    console.log(`[${this.name}] classic connected, cpe=${this.cpe}, mppass=${this.mppassLabel || 'none'}, расширения клиента: ${[...this.exts.keys()].join(', ') || 'нет'}`)
    const bot = this.bot = this.br.createBot({
      host: CFG.mcHost, port: CFG.mcPort, username: this.name, auth: 'offline',
      version: CFG.version, physicsEnabled: false, viewDistance: CFG.viewDistance, hideErrors: true
    })
    // Некоторые серверы шлют registry_data без самих данных: берём их из minecraft-data
    bot._client?.prependListener('registry_data', packet => this.fillRegistry(packet))
    bot.on('error', e => console.error(`[${this.name}] bot error`, e.stack || e.message))
    bot.on('kicked', r => {
      const text = reasonText(r)
      console.log(`[${this.name}] kicked by Paper: ${text}`)
      this.kick(`Kicked: ${text}`.replace(/[^\x20-\x7e]/g, '').slice(0, 64))
    })
    bot.on('end', () => this.close())
    bot.once('spawn', () => this.onSpawn().catch(e => { console.error(e); this.kick('Load error') }))
  }

  fillRegistry (packet) {
    if (!packet.entries) return
    const known = this.br.mcData.loginPacket?.dimensionCodec?.[packet.id]?.entries || []
    for (const e of packet.entries) {
      e.value ??= known.find(k => k.key === e.key)?.value ?? { type: 'compound', value: {} }
    }
  }

  async onSpawn () {
    const bot = this.bot
    // physicsEnabled=false: плавный lookAt (activateBlock, крафт на верстаке) может не завершиться
    const lookAt = bot.lookAt
    if (lookAt) bot.lookAt = point => lookAt(point, true)
    await Promise.race([bot.waitForChunksToLoad(), new Promise(r => setTimeout(r, 8000))])
    this.origin = computeOrigin(bot.entity.position, bot.game)
    this.send(P.ident(CFG.serverName, CFG.motd))
    this.sendTexture()
    this.sendBlockDefs()
    this.sendTextColors()
    this.sendHackControl()
    await this.sendLevel()
    this.hookBot()
    this.ready = true
  }

  /** Посылает уровень целиком и ставит игрока на место бота. */
  async sendLevel () {
    const bot = this.bot
    this.loading = true
    for (const cid of this.ents.values()) this.send(P.despawn(cid))
    const raw = buildLevelRaw(bot.world, this.origin, this.map)
    this.grid = raw
    const parts = await Promise.all(encodeLevel(raw, id => this.wire(id), this.wide).map(b => gzip(b)))
    this.send(P.levelInit())
    parts.forEach((gz, part) => {
      for (let off = 0; off < gz.length; off += 1024) {
        const len = Math.min(1024, gz.length - off)
        // при ExtendedBlocks последний байт пакета — не проценты, а номер массива (0 младшие, 1 старшие)
        const last = this.wide ? part : Math.floor((off + len) * 100 / gz.length)
        this.send(P.levelData(gz.subarray(off, off + len), len, last))
      }
    })
    this.send(P.levelDone())
    this.seen = null // после загрузки уровня клиент может сбросить хотбар: это не выброс
    const e = bot.entity
    const px = e.position.x - this.origin.x; const pz = e.position.z - this.origin.z
    const py = this.unstick(px, e.position.y - this.origin.y, pz)
    this.spawnPlayer(-1, this.name, px, py + EYE, pz, yawByte(e.yaw))
    this.lastY = py + this.origin.y
    this.syncHotbar(true)
    this.syncInventory(true)
    // ClassiCube может сбросить хотбар после загрузки уровня, поэтому шлём ещё раз
    for (const t of [400, 1500, 4000]) setTimeout(() => { if (!this.closed && this.ready) { this.syncHotbar(true); this.syncInventory(true) } }, t)
    setTimeout(() => { if (!this.closed && this.ready) { this.hud?.reset(); this.fx?.reset(); this.syncTab(true); this.sendWeather(true); this.sendStatus(true) } }, 600)
    for (const ent of Object.values(bot.entities || {})) this.trackEntity(ent)
    this.lastReload = Date.now()
    this.loading = false
    this.queueWindow() // досылаем то, что прогрузилось, пока шёл уровень
  }

  /** CPE CustomBlocks + BlockDefinitions: рассылаем определения блоков из .cw; Paper отдаёт только id. */
  sendBlockDefs () {
    const defs = this.map.defs
    if (!defs?.size || !this.exts.has('CustomBlocks') || !this.exts.has('BlockDefinitions')) return
    this.send(CPE.customBlocksLevel(1))
    const ext = this.exts.has('BlockDefinitionsExt'); const xt = this.exts.has('ExtendedTextures')
    for (const [id, d] of defs) if (this.wide || id < 256) this.send(CPE.defineBlock(id, d, ext, xt, this.wide))
  }

  /** CPE TextColors: &0..&f как в Minecraft. */
  sendTextColors () {
    if (!this.exts.has('TextColors')) return
    for (const [ch, [r, g, b]] of Object.entries(TEXT_COLORS)) {
      this.send(CPE.textColor(ch.charCodeAt(0), r, g, b, 255))
    }
  }

  /** CPE HackControl: запрещаем noclip/speed, задаём высоту прыжка как в Paper. */
  sendHackControl () {
    if (!this.exts.has('HackControl')) return
    this.send(CPE.hackControl({
      fly: CFG.hackFly,
      noclip: CFG.hackNoclip,
      speed: CFG.hackSpeed,
      respawn: CFG.hackRespawn,
      thirdPerson: CFG.hackThirdPerson,
      jumpHeight: CFG.jumpHeight
    }))
    console.log(`[${this.name}] HackControl: fly=${CFG.hackFly} noclip=${CFG.hackNoclip} speed=${CFG.hackSpeed} jump=${CFG.jumpHeight}`)
  }

  /** Блоки Paper -> Classic: BulkBlockUpdate пачкой, иначе обычный SetBlock. */
  queueBlock (x, y, z, id) {
    if (!this.exts.has('BulkBlockUpdate')) return this.setBlock(x, y, z, id)
    this.blockQueue.push({ x, y, z, block: this.wire(id) })
    if (this.blockQueue.length >= 256) this.flushBlocks()
    else if (!this.blockTimer) this.blockTimer = setTimeout(() => this.flushBlocks(), 50)
  }

  flushBlocks () {
    if (this.blockTimer) { clearTimeout(this.blockTimer); this.blockTimer = null }
    if (!this.blockQueue.length) return
    this.send(CPE.bulkBlockUpdate(this.blockQueue.splice(0, 256), this.wide))
    if (this.blockQueue.length) this.blockTimer = setTimeout(() => this.flushBlocks(), 50)
  }

  /** CPE: если клиент умеет EnvMapAspect - отдаём ссылку на default.zip. */
  sendTexture () {
    const why = !this.cpe ? 'клиент без CPE' : !fs.existsSync(TEX_FILE) ? `нет файла ${TEX_FILE}`
      : !(this.exts.has('EnvMapAspect') || this.exts.has('EnvMapAppearance')) ? 'клиент не заявил EnvMapAspect/EnvMapAppearance' : ''
    if (why) return console.log(`[${this.name}] текстурпак не отправлен: ${why}`)
    const url = CFG.textureUrl || `http://${String(this.sock.localAddress).replace(/^::ffff:/, '')}:${CFG.httpPort}/default.zip`
    const aspect = CPE.versionOf(this, 'EnvMapAspect')
    const appearance = CPE.versionOf(this, 'EnvMapAppearance')
    const maxLen = aspect >= 2 || appearance >= 2 ? 128 : 64
    if (url.length > maxLen) return console.warn(`[texture] URL длиннее ${maxLen} символов: ${url} (задайте TEXTURE_URL)`)
    // EnvMapAspect (0x28) или старый EnvMapAppearance (0x1E)
    if (aspect) this.send(CPE.mapUrl(url, aspect))
    else this.send(CPE.mapAppearance(url, appearance))
    console.log(`[${this.name}] текстурпак отправлен: ${url}`)
  }

  /* --- статусбар: HP и еда над хотбаром (CPE MessageTypes), команда .status --- */
  statusText () {
    const b = this.bot
    const hp = Math.max(0, Math.ceil(b.health ?? 0)); const food = Math.max(0, Math.round(b.food ?? 0))
    const bar = (v, c) => { const f = Math.min(10, Math.round(v / 2)); return `&8I${c}${'o'.repeat(f)}&8${'o'.repeat(10 - f)}I` }
    return `${bar(hp, '&c')} &f${hp} hp ${bar(food, '&6')} &f${food} food`
  }

  /** HP и еда рисуются в HUD справа сверху; здесь только .status в чат и очистка надписи над хотбаром. */
  sendStatus (force, chat) {
    if (!this.ready || !this.bot) return
    if (chat) return this.sendChat(this.statusText())
    if (this.lastStatus !== null || Date.now() < (this.actionUntil || 0)) return
    this.lastStatus = '' // временная надпись отжила своё - стираем
    if (this.exts.has('MessageTypes')) this.send(CPE.message('', 100))
  }

  /* --- погода (CPE EnvWeatherType): дождь/гроза -> дождь --- */
  sendWeather (force) {
    if (!this.exts.has('EnvWeatherType') || !this.bot) return
    const w = this.bot.isRaining ? 1 : 0
    if (!force && w === this.weather) return
    this.weather = w
    this.send(CPE.weather(w))
  }

  /* --- TAB (CPE ExtPlayerList): см. hud.js --- */
  syncTab (force) {
    if (CFG.showTab && this.exts.has('ExtPlayerList') && this.bot?.players) this.hud?.tab(force)
  }

  /* --- догрузка чанков в уже открытый мир --- */
  queueWindow () {
    const o = this.origin
    for (let cz = o.z >> 4; cz <= (o.z + SZ - 1) >> 4; cz++) {
      for (let cx = o.x >> 4; cx <= (o.x + SX - 1) >> 4; cx++) this.chunkQueue.add(`${cx},${cz}`)
    }
  }

  /**
   * Порядок догрузки: 1) земля прямо под игроком, 2) слой на высоте игрока в новых чанках
   * (ближние первыми), 3) остальная высота.
   */
  sendNextChunk () {
    if (!this.ready || this.loading || this.sock.writableLength > 512 * 1024) return
    const me = this.bot.entity.position
    const around = diffAround(this.bot.world, this.origin, this.map, this.grid, me)
    if (around.length) {
      this.sendChanges(around)
      this.liftPlayer(Math.floor(me.x) >> 4, Math.floor(me.z) >> 4)
    }

    const nearest = keys => {
      let best; let bestD = Infinity
      for (const k of keys) {
        const [cx, cz] = k.split(',').map(Number)
        const d = (cx * 16 + 8 - me.x) ** 2 + (cz * 16 + 8 - me.z) ** 2
        if (d < bestD) { bestD = d; best = k }
      }
      return best
    }
    const feet = Math.floor(me.y) - this.origin.y
    for (let n = 0; n < 3 && this.fresh.size; n++) {
      const key = nearest(this.fresh)
      this.fresh.delete(key)
      this.chunkQueue.add(key) // низ и верх дошлём позже
      this.sendColumn(key, feet - 6, feet + 10)
    }
    if (this.fresh.size) return
    const key = nearest(this.chunkQueue)
    if (key === undefined) return
    this.chunkQueue.delete(key)
    this.sendColumn(key)
  }

  sendColumn (key, y0, y1) {
    const [cx, cz] = key.split(',').map(Number)
    const changes = diffColumn(this.bot.world, this.origin, this.map, this.grid, cx, cz, y0, y1)
    if (!changes.length) return
    this.sendChanges(changes)
    this.liftPlayer(cx, cz)
  }

  sendChanges (changes) {
    while (this.blockQueue.length) this.flushBlocks() // старые изменения уходят раньше новых
    if (this.exts.has('BulkBlockUpdate')) {
      for (let i = 0; i < changes.length; i += 256) this.send(CPE.bulkBlockUpdate(changes.slice(i, i + 256).map(c => ({ ...c, block: this.wire(c.block) })), this.wide))
    } else {
      for (const c of changes) this.setBlock(c.x, c.y, c.z, c.block)
    }
  }

  /** Если под игроком прогрузилась земля и он оказался внутри блока, поднимаем его. */
  liftPlayer (cx, cz) {
    const e = this.bot.entity; const o = this.origin
    if (Math.floor(e.position.x) >> 4 !== cx || Math.floor(e.position.z) >> 4 !== cz) return
    const px = e.position.x - o.x; const pz = e.position.z - o.z
    const y = e.position.y - o.y
    const py = this.unstick(px, y, pz)
    if (py === y) return
    this.send(P.teleport(-1, px, py + EYE, pz, yawByte(e.yaw), 0))
    this.lastY = py + o.y
  }

  /**
   * Сервер молчит или под игроком ещё не прогружено: держим его на месте,
   * чтобы не провалился. Камера при этом свободна (ExtEntityTeleport только с позицией).
   */
  holdTick () {
    if (!this.ready || this.loading || !this.exts.has('ExtEntityTeleport')) { this.hold = null; return }
    const now = Date.now()
    const p = this.bot.entity.position
    const cx = Math.floor(p.x) >> 4; const cz = Math.floor(p.z) >> 4
    const silent = now - this.lastPacket
    const lagging = silent > 2500
    const unloaded = !this.bot.world.getColumn(cx, cz) || this.fresh.has(`${cx},${cz}`)
    if (!lagging && !unloaded) { this.hold = null; return }
    this.hold ??= { since: now, shown: 0 }
    if (!lagging && now - this.hold.since > 10000) return // не держим вечно, если чанк так и не пришёл

    const o = this.origin
    const tp = Buffer.alloc(11)
    tp[0] = 0x36; tp[1] = 255; tp[2] = 1 // только позиция, мгновенно
    tp.writeInt16BE(Math.round((p.x - o.x) * 32), 3)
    tp.writeInt16BE(Math.round((p.y - o.y + EYE) * 32), 5)
    tp.writeInt16BE(Math.round((p.z - o.z) * 32), 7)
    this.send(tp)
    if (this.exts.has('VelocityControl')) this.send(velocityPacket(0, 0, 0, false)) // не копим скорость падения

    if (lagging && now - this.hold.shown >= 500) {
      this.hold.shown = now
      const text = `[YZ BRIDGE INFO] HOST LAGGING ${Math.floor(silent / 1000)} SECONDS`
      this.actionUntil = now + 1500 // статус HP не затирает надпись
      this.lastStatus = null
      if (this.exts.has('MessageTypes')) this.send(CPE.message('&c' + text, 100))
      else this.sendChat('&c' + text)
    }
  }

  hookBot () {
    const bot = this.bot
    bot.on('chunkColumnLoad', p => { const k = `${p.x >> 4},${p.z >> 4}`; this.chunkQueue.add(k); this.fresh.add(k) })
    this.lastPacket = Date.now()
    bot._client.on('packet', () => { this.lastPacket = Date.now() })
    this.holdTimer = setInterval(() => this.holdTick(), 50)
    this.chunkTimer = setInterval(() => this.sendNextChunk(), 50)
    this.queueWindow()
    this.hud = new Hud(this)
    this.fx = new Fx(this)
    this.fx.reset()
    bot.on('messagestr', (msg, position) => { if (position !== 'game_info') this.sendChat(msg) })
    bot.on('blockUpdate', (oldB, newB) => {
      if (!this.ready || !newB) return
      const p = newB.position
      const x = p.x - this.origin.x; const y = p.y - this.origin.y; const z = p.z - this.origin.z
      if (x < 0 || y < 0 || z < 0 || x >= SX || y >= SY || z >= SZ) return
      const id = this.map[newB.stateId]
      this.grid[(y * SZ + z) * SX + x] = id
      if (oldB && this.map[oldB.stateId] === id) return
      this.queueBlock(x, y, z, id)
    })
    bot.on('forcedMove', () => {
      if (!this.ready) return
      this.peakY = null // телепорт - не падение
      if (this.outsideWindow(bot.entity.position)) return this.reload()
      const e = bot.entity
      const px = e.position.x - this.origin.x; const pz = e.position.z - this.origin.z
      const py = this.unstick(px, e.position.y - this.origin.y, pz)
      this.send(P.teleport(-1, px, py + EYE, pz, yawByte(e.yaw), 0))
      this.lastY = py + this.origin.y
    })
    bot.inventory?.on('updateSlot', slot => { if (slot >= 36 && slot <= 44) this.syncHotbar() })
    this.hotTimer = setInterval(() => { this.syncHotbar(); this.syncInventory() }, 1000) // страховка, если событие инвентаря пропущено
    bot.on('health', () => this.sendStatus())
    bot.on('weatherUpdate', () => this.sendWeather())
    for (const ev of ['playerJoined', 'playerLeft', 'playerUpdated']) bot.on(ev, () => this.syncTab())
    // objectData падающего блока mineflayer не сохраняет
    bot._client.on('spawn_entity', p => { const e = bot.entities[p.entityId]; if (e) { e.objectData = p.objectData; if (e.name === 'falling_block') { this.forgetEntity(e.id); this.trackEntity(e) } } })
    this.moveTimer = setInterval(() => this.moveEntities(), 50)
    bot.on('entitySpawn', e => this.trackEntity(e))
    bot.on('entityMoved', e => this.trackEntity(e))
    bot.on('entityUpdate', e => { if (e.name === 'item' && !this.ents.has(e.id)) this.trackEntity(e) })
    bot.on('entityGone', e => {
      this.forgetEntity(e.id)
    })
    bot.on('death', () => {
      this.sendChat('&cYou died. Respawning...')
      setTimeout(() => { try { bot.respawn() } catch {} }, 1200)
    })
    if (CFG.autoDefend) this.defendTimer = setInterval(() => this.autoDefend(), 500)
  }

  /**
   * Если клиентские координаты (x, y=ноги, z) оказались внутри твёрдого блока Classic,
   * поднимает игрока до ближайшего свободного места (до 24 блоков вверх).
   */
  unstick (x, y, z) {
    if (!this.grid) return y
    const gx = Math.floor(x); const gz = Math.floor(z)
    const cy = Math.floor(y)
    const solid = this.map.solid
    const free = id => !solid[id]
    const at = yy => (gx < 0 || gz < 0 || gx >= SX || gz >= SZ || yy < 0 || yy >= SY) ? 0 : this.grid[(yy * SZ + gz) * SX + gx]
    const feetOk = yy => { const id = at(yy); return free(id) || (solid[id] === 2 && yy === cy && y - cy >= 0.49) }
    if (feetOk(cy) && free(at(cy + 1))) return y
    for (let i = 1; i <= 24; i++) if (free(at(cy + i)) && free(at(cy + i + 1))) return cy + i
    return y
  }

  /** Выпавший предмет или снаряд -> маленький блок (ChangeModel: "id блока|масштаб"). */
  objectModel (e) {
    let name; let fallback; let scale = 0.4
    if (e.name === 'item') { // данные предмета приходят чуть позже спавна
      try { name = e.getDroppedItem?.()?.name } catch {}
      if (!name) return null
      fallback = name
    } else {
      const o = objectOf(e.name)
      if (!o) return null
      ;({ item: name, block: fallback, scale } = o)
      if (e.name === 'falling_block') { // какой именно блок падает
        const b = this.br.mcData.blocksByStateId[e.objectData]
        if (b) return `${this.wire(this.map[e.objectData])}|1`
      }
    }
    const id = this.map.items?.get(name) ?? (this.itemId(name) || this.itemClassic({ name: fallback }))
    return `${this.wire(id)}|${scale}`
  }

  /**
   * Обычный AddEntity (0x07) сам добавляет ник в TAB ClassiCube, вдобавок к записи сервера.
   * ExtAddEntity2 этого не делает: в TAB остаётся только то, что прислал сервер (hud.js).
   */
  spawnPlayer (id, name, x, y, z, yaw) {
    if (this.exts.has('ExtPlayerList')) this.send(CPE.spawnEntity(id, x, y, z, yaw, name))
    else this.send(P.spawn(id, name, x, y, z, yaw, 0))
  }

  /* --- другие игроки, мобы, предметы --- */
  trackEntity (e) {
    if (!this.ready && !this.loading) return
    if (!e || e === this.bot.entity) return
    const isP = e.type === 'player' && !!e.username
    let cid = this.ents.get(e.id)
    if (!this.inWindow(e.position)) return this.forgetEntity(e.id)
    if (cid !== undefined) return // позицию плавно ведёт moveEntities()
    const mob = isP ? null : MOBS[e.name]
    const model = isP ? null : mob || this.objectModel(e)
    if (!isP && (!model || !this.exts.has('ChangeModel'))) return
    if (!isP && !mob && this.objects.size >= MAX_OBJECTS) return
    const used = new Set(this.ents.values())
    for (cid = 0; cid < 127 && used.has(cid); cid++);
    if (cid >= (isP ? 127 : MAX_MOBS_ID)) return
    this.ents.set(e.id, cid)
    if (!isP && !mob) this.objects.add(e.id)
    const o = this.origin; const p = e.position
    const x = p.x - o.x; const y = p.y - o.y + EYE; const z = p.z - o.z
    if (isP) this.spawnPlayer(cid, e.username, x, y, z, yawByte(e.yaw))
    else { this.send(CPE.spawnEntity(cid, x, y, z, yawByte(e.yaw))); this.send(CPE.model(cid, model)) }
  }

  inWindow (p) {
    const o = this.origin
    const x = p.x - o.x; const y = p.y - o.y; const z = p.z - o.z
    return x >= 0 && y >= 0 && z >= 0 && x < SX && y < SY && z < SZ
  }

  forgetEntity (id) {
    const cid = this.ents.get(id)
    if (cid === undefined) return
    this.ents.delete(id); this.motion.delete(id); this.objects.delete(id)
    this.send(P.despawn(cid))
  }

  clearEntities () { this.ents.clear(); this.motion.clear(); this.objects.clear() }

  /**
   * 20 раз в секунду: Paper присылает позиции редко (мобы - раз в 3 тика, стрелы - ещё реже),
   * поэтому между ними двигаем сущность по отрезку, а снаряды - по их скорости.
   */
  moveEntities () {
    if (!this.ready || this.loading) return
    const now = Date.now()
    for (const [id, cid] of this.ents) {
      const e = this.bot.entities[id]
      if (!e) continue
      const p = e.position
      let m = this.motion.get(id)
      if (!m) this.motion.set(id, m = { from: p.clone(), to: p.clone(), cur: p.clone(), t: now, dur: 150, sent: '' })
      if (!m.to.equals(p)) {
        m.from = m.cur.clone()
        m.dur = Math.max(50, Math.min(200, now - m.t))
        m.to = p.clone(); m.t = now
      }
      const k = Math.min(1, (now - m.t) / m.dur)
      let next = m.from.plus(m.to.minus(m.from).scaled(k))
      const g = objectOf(e.name)?.gravity
      const v = e.velocity
      if (g !== undefined && v && k === 1) {
        const n = Math.min(20, (now - m.t - m.dur) / 50) // тиков без новостей от сервера
        const guess = m.to.offset(v.x * n, v.y * n - g * n * n / 2, v.z * n)
        next = this.bot.blockAt(guess)?.boundingBox === 'block' ? m.cur : guess // в стену не улетаем
      }
      m.cur = next
      if (!this.inWindow(next)) continue
      const o = this.origin
      const b = P.teleport(cid, next.x - o.x, next.y - o.y + EYE, next.z - o.z, yawByte(e.yaw), 0)
      const key = b.toString('latin1')
      if (key === m.sent) continue
      m.sent = key
      this.send(b)
    }
  }

  /* --- бой и слоты --- */

  /** classic id -> сущность mineflayer. */
  entityByClassicId (cid) {
    for (const [id, c] of this.ents) if (c === cid) return this.bot.entities[id]
    return null
  }

  /** Лучшее оружие в хотбаре Paper: -1 = не менять слот. */
  weaponSlot () {
    const slots = this.bot?.inventory?.slots || []
    let best = -1; let bestScore = 0
    for (let i = 0; i < 9; i++) {
      const n = slots[36 + i]?.name || ''
      const tier = /netherite/.test(n) ? 5 : /diamond/.test(n) ? 4 : /iron/.test(n) ? 3 : /stone/.test(n) ? 2 : /golden/.test(n) ? 1 : 0
      const score = /_sword$/.test(n) ? 100 + tier : /_axe$/.test(n) ? 80 + tier : 0
      if (score > bestScore) { bestScore = score; best = i }
    }
    return best
  }

  /** Клик по мобу из Classic (CPE PlayerClick, левая кнопка). */
  onPlayerClick (p) {
    if (!this.ready || this.loading) return
    const c = CPE.readPlayerClick(p)
    if (!c.pressed) return
    if (c.button === 1) { // ПКМ: дверь/табличка важнее, иначе надеваем броню из руки
      if (c.targetId === 255 && this.useBlock(c)) return
      items.wearHeld(this)
      return
    }
    if (c.button !== 0 || c.targetId === 255) return
    const ent = this.entityByClassicId(c.targetId)
    if (ent && !this.objects.has(ent.id)) this.attackEntity(ent) // за удар по предмету или стреле Paper кикает
  }

  /** ПКМ по двери, люку или калитке -> открыть/закрыть на сервере. true = клик обработан. */
  useBlock (c) {
    if (c.x >= SX || c.y >= SY || c.z >= SZ) return // клик не по блоку
    const o = this.origin
    const pos = new Vec3(o.x + c.x, o.y + c.y, o.z + c.z)
    const block = this.bot.blockAt(pos)
    if (block && /_sign$/.test(block.name)) { this.readSign(block); return true }
    if (!block || !/_(door|trapdoor|fence_gate)$/.test(block.name)) return
    this.usedAt = Date.now() // ClassiCube следом может попытаться поставить блок: не даём
    const key = String(pos)
    if (this.lastUse?.key === key && this.usedAt - this.lastUse.time < 300) return true
    this.lastUse = { key, time: this.usedAt }
    if (block.name.startsWith('iron_')) { this.sendChat('&cIron door: needs redstone'); return true }
    // грань ClassiCube: -x, +x, -z, +z, -y, +y
    const face = [[-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0]][c.face] || [0, 1, 0]
    console.log(`[${this.name}] открываю ${block.name} ${pos}`)
    this.bot.activateBlock(block, new Vec3(...face)).catch(e => console.error(`[${this.name}] дверь:`, e.stack || e.message))
    return true
  }

  attackEntity (ent) {
    if (!ent || !this.bot) return
    const now = Date.now()
    if (now - this.lastAttack < 600) return // кулдаун Paper
    this.lastAttack = now
    const slots = this.bot.inventory?.slots || []
    const cur = this.bot.quickBarSlot ?? 0
    const curWeapon = /_(?:sword|axe)$/.test(slots[36 + cur]?.name || '')
    const slot = curWeapon ? cur : this.weaponSlot()
    if (slot >= 0) this.bot.setQuickBarSlot(slot)
    try { this.bot.attack(ent) } catch {}
  }

  /** Автооборона: ближайший враждебный моб в радиусе AUTO_ATTACK_RANGE. */
  autoDefend () {
    if (!CFG.autoDefend || !this.ready || !this.bot) return
    if (Date.now() - this.lastAttack < 600) return
    const me = this.bot.entity?.position
    if (!me) return
    const max = CFG.autoAttackRange * CFG.autoAttackRange
    let best = null; let bestD = max
    for (const e of Object.values(this.bot.entities || {})) {
      if (!e || e === this.bot.entity || !e.position || !HOSTILE.has(e.name)) continue
      const dx = e.position.x - me.x; const dy = e.position.y - me.y; const dz = e.position.z - me.z
      const d = dx * dx + dy * dy + dz * dz
      if (d < bestD) { bestD = d; best = e }
    }
    if (best) this.attackEntity(best)
  }

  /** Клиент переключил слот хотбара. value: номер хотбара в старшем байте, слот в младшем. */
  onNotify (p) {
    if (p.readUInt16BE(1) !== 8) return
    const value = p.readUInt16BE(3)
    this.altBar = !!(value >> 8)
    if (this.altBar) return // второй хотбар ClassiCube в Paper не отражаем
    this.hotIndex = value & 255
    this.held = null
    if (!this.ready || !this.bot || this.hotIndex > 8) return
    this.bot.setQuickBarSlot(this.hotIndex)
    this.sendChat(this.slotText(this.hotIndex))
  }

  /** Блок в руке изменился: берём тот же на сервере, при выборе из меню B перекладываем предмет. */
  onHeld (type) {
    const i = this.hotIndex
    // G (DropBlock) пакета не шлёт: клиент просто очищает свой слот, и блок в руке становится 0.
    // Выброс = в том же слоте был предмет, стал воздух, хотя сервер воздух туда не отправлял.
    const before = this.seen
    this.seen = { slot: i, type }
    if (!type && before?.type && before.slot === i && this.hotbar[i] && !this.altBar && !this.swapping &&
        this.exts.has('NotifyAction') && this.exts.has('SetHotbar')) return items.dropOne(this, i)
    if (type === this.held || this.swapping) return
    if (Date.now() - (this.hotSentAt[i] || 0) < 1000) return // ещё летит наш SetHotbar
    this.held = type
    const slots = this.bot.inventory.slots
    const is = n => this.wire(this.itemClassic(slots[n])) === type
    if (is(36 + i)) {
      if (this.bot.quickBarSlot !== i) this.bot.setQuickBarSlot(i)
      return
    }
    if (!type) return
    let from = 36
    while (from <= 44 && !is(from)) from++
    if (from > 44) for (from = 9; from <= 35 && !is(from); from++);
    if (from === 36 && !is(36)) return
    if (!is(from)) return
    this.swapping = true
    this.bot.setQuickBarSlot(i)
    this.bot.clickWindow(from, i, 2) // как нажатие цифры над предметом
      .catch(e => console.error(`[${this.name}] инвентарь:`, e.message))
      .finally(() => { this.swapping = false; this.syncHotbar(); this.syncInventory() })
  }

  /** CPE InventoryOrder: в меню B только то, что есть в инвентаре Paper. */
  syncInventory (force) {
    if (!this.exts.has('InventoryOrder') || !this.bot?.inventory) return
    const ids = []
    for (let n = 9; n <= 44; n++) {
      const id = this.wire(this.itemClassic(this.bot.inventory.slots[n]))
      if (id && !ids.includes(id)) ids.push(id)
    }
    if (!force && ids.join() === this.invShown.join()) return
    let hide = this.invShown
    if (force) { // сначала прячем вообще все блоки
      hide = new Set(Array.from({ length: 65 }, (_, n) => n + 1))
      for (const id of this.map.defs?.keys() || []) if (this.wide || id < 256) hide.add(id)
    }
    for (const id of hide) this.send(CPE.inventoryOrder(id, 0, this.wide))
    ids.forEach((id, n) => this.send(CPE.inventoryOrder(id, n + 1, this.wide)))
    this.invShown = ids
  }

  /** Классический SetBlock всегда несёт блок в руке (и при ломании): выбираем такой же слот в Paper. */
  selectHeld (type) {
    const slots = this.bot.inventory.slots
    const is = i => this.wire(this.itemClassic(slots[36 + i])) === type
    if (is(this.hotIndex)) return this.bot.setQuickBarSlot(this.hotIndex)
    if (is(this.bot.quickBarSlot ?? 0)) return
    for (let i = 0; i < 9; i++) if (is(i)) return this.bot.setQuickBarSlot(i)
  }

  /** ПКМ по табличке -> её текст в чат. */
  readSign (block) {
    this.usedAt = Date.now() // чтобы клиент не поставил блок на табличку
    const lines = block.getSignText().join('\n').split('\n').filter(t => t.trim())
    if (!lines.length) return this.sendChat('&7The sign is empty')
    this.sendChat('&e--- Sign ---')
    for (const line of lines) this.sendChat(line)
  }

  /** "[slot 3] iron_pickaxe x1 200/250" */
  slotText (i) {
    const item = this.bot?.inventory?.slots[36 + i]
    return `&7[slot ${i + 1}] &f${items.describe(item)}`
  }

  /** Выбрать слот Paper из Classic-чата: !slot 1..9. */
  selectSlot (n) {
    if (!(n >= 0 && n < 9) || !this.bot) return false
    try { this.bot.setQuickBarSlot(n) } catch { return false }
    this.sendChat(this.slotText(n))
    return true
  }

  showSlot () {
    const i = this.bot?.quickBarSlot ?? 0
    this.sendChat(this.slotText(i))
    const off = this.bot?.inventory?.slots[items.OFFHAND]
    if (off) this.sendChat(`&7[off] &f${items.describe(off)}`)
  }

  /* --- Classic -> Paper --- */
  outsideWindow (p) {
    const o = this.origin; const m = CFG.edgeMargin
    return p.x - o.x < m || p.x - o.x > SX - m || p.z - o.z < m || p.z - o.z > SZ - m ||
      p.y - o.y < 8 || p.y - o.y > SY - 16
  }

  onPing (p) {
    if (p[1] === 0) return this.send(Buffer.from(p)) // пинг клиента: вернуть как есть
    if (p.readUInt16BE(2) === this.pingId) this.pong?.()
  }

  /**
   * Перенос окна мира без экрана загрузки: переписываем изменившиеся блоки прямо в открытой карте
   * и тем же пакетом данных бесшовно сдвигаем игрока.
   */
  async shiftWindow () {
    this.loading = true
    this.shifting = true
    this.missed = [] // клики, пришедшие со старыми координатами
    this.digging?.cancel()
    try {
      await Promise.race([this.bot.waitForChunksToLoad(), new Promise(r => setTimeout(r, 1500))])
      if (this.closed) return
      const old = this.origin
      const next = computeOrigin(this.bot.entity.position, this.bot.game)
      next.x = Math.round(next.x / 16) * 16
      next.z = Math.round(next.z / 16) * 16
      const height = this.bot.entity.position.y - old.y
      if (height >= 8 && height <= SY - 16) next.y = old.y // по высоте не двигаем без нужды: меньше изменений

      while (this.blockQueue.length) this.flushBlocks()
      const grid = buildLevelRaw(this.bot.world, next, this.map)
      const out = []; let batch = []; let count = 0
      const flush = () => { if (batch.length) out.push(CPE.bulkBlockUpdate(batch, this.wide)); batch = [] }
      const me = this.bot.entity.position
      const mx = me.x - next.x; const my = me.y - next.y; const mz = me.z - next.z
      const near = []; const far = []
      for (let i = 0; i < grid.length; i++) {
        const block = this.wire(grid[i])
        if (block === this.wire(this.grid[i])) continue
        const x = i % SX; const z = Math.floor(i / SX) % SZ; const y = Math.floor(i / (SX * SZ))
        const close = y >= my - 6 && y <= my + 10 && Math.abs(x - mx) < 24 && Math.abs(z - mz) < 24
        ;(close ? near : far).push({ index: i, block })
      }
      for (const c of near.concat(far)) {
        batch.push(c); count++
        if (batch.length === 256) flush()
      }
      flush()

      const tp = Buffer.alloc(11)
      tp[0] = 0x36; tp[1] = 255
      tp[2] = 7 // есть позиция, режим "относительный бесшовный"
      tp.writeInt16BE((old.x - next.x) * 32, 3)
      tp.writeInt16BE((old.y - next.y) * 32, 5)
      tp.writeInt16BE((old.z - next.z) * 32, 7)
      this.pingId = ((this.pingId || 0) + 1) & 0xffff
      const answered = new Promise(resolve => { const done = () => { this.prevOrigin = null; this.pong = null; clearTimeout(timer); resolve() }
        const timer = setTimeout(done, 8000)
        this.pong = done
      })
      out.push(tp, CPE.twoWayPing(this.pingId))

      this.prevOrigin = old
      this.origin = next
      this.grid = grid
      this.fresh.clear() // всё загруженное уже в grid, иначе holdTick дёрнет игрока
      this.lastY = this.bot.entity.position.y
      this.send(Buffer.concat(out))
      for (const cid of this.ents.values()) this.send(P.despawn(cid))
      this.clearEntities()
      for (const ent of Object.values(this.bot.entities || {})) this.trackEntity(ent)
      console.log(`[${this.name}] окно мира сдвинуто без перезагрузки: ${count} блоков`)

      await answered // до ответа клиент шлёт ещё старые координаты
      for (const [x, y, z] of this.missed) this.setBlock(x, y, z, this.grid[(y * SZ + z) * SX + x])
      this.queueWindow()
    } catch (e) {
      console.error('shift', e)
    } finally {
      this.prevOrigin = null
      this.lastReload = Date.now()
      this.shifting = false
      this.loading = false
    }
  }

  reload () {
    if (this.loading || Date.now() - this.lastReload < 2000) return
    if (['BulkBlockUpdate', 'ExtEntityTeleport', 'TwoWayPing'].every(e => this.exts.has(e))) return this.shiftWindow()
    this.loading = true
    ;(async () => {
      try {
        await Promise.race([this.bot.waitForChunksToLoad(), new Promise(r => setTimeout(r, 4000))])
        this.origin = computeOrigin(this.bot.entity.position, this.bot.game)
        for (const cid of this.ents.values()) this.send(P.despawn(cid))
        this.clearEntities()
        await this.sendLevel()
      } catch (e) { console.error('reload', e); this.loading = false }
    })()
  }

  onMove (p) {
    if (!this.ready || (this.loading && !this.shifting)) return // при сдвиге окна позицию берём
    if (this.exts.has('HeldBlock')) this.onHeld(this.wide ? p.readUInt16BE(1) : p[1])
    if (this.hold && Date.now() - this.hold.since < 10000) return // пока держим, позицию клиента не берём
    if (this.hold && Date.now() - this.lastPacket > 2500) return
    const o = this.prevOrigin || this.origin; const e = this.bot.entity // до pong клиент в старых координатах
    const w = this.wide ? 1 : 0 // при ExtendedBlocks поле id игрока занимает 2 байта
    const x = o.x + p.readInt16BE(2 + w) / 32
    const y = o.y + p.readInt16BE(4 + w) / 32 - EYE
    const z = o.z + p.readInt16BE(6 + w) / 32
    e.position.set(x, y, z)
    pushOut(this.bot, e.position) //  не даём Paper откатывать игрока из-за разницы хитбоксов
    e.onGround = Math.abs(e.position.y - this.lastY) < 0.001
    this.lastY = e.position.y
    if (!e.onGround) this.peakY = Math.max(this.peakY ?? e.position.y, e.position.y)
    else {
      if (this.peakY !== null && this.peakY - e.position.y >= 1) this.fx?.landing(e.position)
      this.peakY = e.position.y
    }
    e.yaw = (p[8 + w] * 360 / 256 + 180) * Math.PI / 180 // гипотеза: углы Classic = Notchian
    e.pitch = -((p[9 + w] > 127 ? p[9 + w] - 256 : p[9 + w]) * 360 / 256) * Math.PI / 180
    if (this.outsideWindow(e.position)) this.reload()
  }

  onChat (p) {
    const msg = readStr(p, 2).trim()
    if (!msg || !this.ready) return
    handleChat(this, msg)
  }

  onSetBlock (p) {
    if (this.shifting) this.missed.push([p.readInt16BE(1), p.readInt16BE(3), p.readInt16BE(5)].map((v, i) => Math.max(0, Math.min(127, v))))
    if (!this.ready || this.loading) return
    const [x, y, z] = [p.readInt16BE(1), p.readInt16BE(3), p.readInt16BE(5)]
    const mode = p[7]; const type = this.wide ? p.readUInt16BE(8) : p[8]
    if (x < 0 || y < 0 || z < 0 || x >= SX || y >= SY || z >= SZ) return
    if (mode === 1 && Date.now() - (this.usedAt || 0) < 500) { // это был клик по двери, а не установка
      const real = this.bot.blockAt(new Vec3(this.origin.x + x, this.origin.y + y, this.origin.z + z))
      if (real) this.setBlock(x, y, z, this.map[real.stateId])
      return
    }
    let seq = 0
    if (mode === 0) {
      const at = new Vec3(this.origin.x + x, this.origin.y + y, this.origin.z + z)
      if (this.digging?.pos.equals(at)) { // повторный клик: копание не начинаем заново
        this.setBlock(x, y, z, this.map[this.bot.blockAt(at).stateId])
        return
      }
      seq = ++this.digSeq
      this.digging?.cancel() // клик по другому блоку бросает прежний, как в Minecraft
    }
    // действия по очереди, чтобы dig/place не пересекались
    this.work = this.work.then(async () => {
      const o = this.origin
      const pos = new Vec3(o.x + x, o.y + y, o.z + z)
      try {
        if (mode === 0) {
          await this.breakBlock(pos, seq, type)
        } else {
          try { await this.place(pos, type) } finally { this.resyncHotbar() }
        }
      } catch (e) { console.error(`[${this.name}] ${mode === 0 ? 'ломание' : 'установка'}:`, e.stack || e.message) } // ниже вернём реальный блок
      const real = this.bot.blockAt(pos)
      if (real) this.setBlock(x, y, z, this.map[real.stateId])
    }).catch(() => {})
  }

  /**
   * Ломает блок так, что мир бота меняет только сервер.
   * bot.dig() сам ставит воздух, даже если сервер отменил ломание (WorldEdit, приват).
   * Пока блок копается, в ClassiCube он остаётся на месте.
   */
  async breakBlock (pos, seq, type) {
    const bot = this.bot
    this.selectHeld(type) // берём на сервере то, что в руке в ClassiCube
    const b = bot.blockAt(pos)
    const log = text => console.log(`[${this.name}] копание ${pos}: ${text}`)
    if (!b || b.name === 'air') return log('у сервера здесь воздух')
    const time = bot.digTime(b)
    const held = bot.heldItem?.name || 'рука'
    const far = bot.entity.position.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5))
    log(`${b.name}, в руке ${held}, ${Math.round(time)} мс, расстояние ${far.toFixed(1)}, на земле ${bot.entity.onGround}, режим ${bot.game?.gameMode}`)
    if (time === Infinity) return log('этот блок сломать нельзя')
    const note = text => {
      this.actionUntil = Date.now() + 1500
      this.lastStatus = null
      if (this.exts.has('MessageTypes')) this.send(CPE.message(text, 100))
    }
    const show = () => {
      const o = this.origin
      this.setBlock(pos.x - o.x, pos.y - o.y, pos.z - o.z, this.map[b.stateId])
    }
    if (time > 0) {
      show() // клиент уже убрал блок: возвращаем, пока сервер не сломал
      if (seq !== this.digSeq) return // пока ждали очереди, кликнули по другому блоку
    }
    await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true)

    const event = `blockUpdate:${b.position}`
    let finish
    const answer = new Promise(resolve => { finish = resolve })
    // тот же блок в ответе не считаем отказом: сервер может прислать его и при обычном копании
    const onUpdate = (oldB, newB) => { if (newB && newB.name !== b.name) finish('changed') }
    bot.on(event, onUpdate)
    const wait = ms => {
      let t
      return Promise.race([answer, new Promise(r => { t = setTimeout(r, ms, null) })]).finally(() => clearTimeout(t))
    }
    const dig = status => bot._client.write('block_dig', {
      status, location: b.position, face: 1, sequence: status === 1 ? 0 : bot._nextSequence ? bot._nextSequence() : (this.blockSeq = (this.blockSeq || 0) + 1)
    })

    try {
      if (time > 0) this.digging = { pos, cancel: () => finish('cancel') }
      dig(0) // начал ломать
      bot.swingArm()
      if (time === 0) {
        if (await wait(1000)) this.fx?.blockBreak(pos, b.stateId)
        return
      }
      const started = Date.now()
      const swing = setInterval(() => {
        bot.swingArm()
        note(`&eBreaking ${Math.min(99, Math.floor((Date.now() - started) * 100 / time))}%`)
      }, 250)
      const reply = await wait(time + 50)
      clearInterval(swing)
      if (reply === 'cancel') { log(`прерван кликом по другому блоку через ${Date.now() - started} мс`); return dig(1) }
      if (!reply) {
        dig(2) // закончил
        // при низком TPS сервер доламывает позже, поэтому ждём с запасом
        const late = await wait(Math.max(1500, time / 2))
        if (late === 'cancel') return log('прерван кликом по другому блоку')
        if (!late) { note('&cServer did not let you break the block'); return log('СЕРВЕР НЕ СЛОМАЛ (спавн-защита, приват, плагин?)') }
      }
      this.fx?.blockBreak(pos, b.stateId)
      log('сломан')
    } finally {
      this.digging = null
      bot.removeListener(event, onUpdate)
    }
  }

  async place (pos, type) {
    const slot = this.hotbarSlotFor(type)
    if (slot < 0) {
      const have = Array.from({ length: 9 }, (_, i) => this.bot.inventory.slots[36 + i]).map(it => it ? `${it.name}=${this.wire(this.itemClassic(it))}` : '-')
      throw new Error(`no item: клиент ставит id ${type} (${this.map.defs?.get(type)?.Name || '?'}), хотбар: ${have.join(' | ')}`)
    }
    this.bot.setQuickBarSlot(slot)
    for (const f of [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(-1, 0, 0), new Vec3(1, 0, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1)]) {
      const ref = this.bot.blockAt(pos.plus(f))
      if (ref && ref.boundingBox === 'block') return this.bot.placeBlock(ref, f.scaled(-1))
    }
    throw new Error('no reference block')
  }

  /* --- хотбар (9 слотов, CPE SetHotbar) --- */
  itemClassic (item) {
    if (!item) return 0
    const id = this.itemId(item.name) //                  не блок -> стекло
    return id === undefined || id === 0 ? GLASS : id
  }

  hotbarSlotFor (type) {
    const slots = this.bot.inventory.slots
    // сначала выбранный в ClassiCube слот, потом остальные
    const order = [...new Set([this.hotIndex, this.bot.quickBarSlot ?? 0, 0, 1, 2, 3, 4, 5, 6, 7, 8])]
    const id = i => this.wire(this.itemClassic(slots[36 + i]))
    const exact = order.find(i => slots[36 + i] && id(i) === type)
    if (exact !== undefined) return exact
    // ClassiCube сам поворачивает брёвна и т.п. и присылает другой id того же блока (-UD, -NS, Top...)
    const family = n => { const d = this.map.defs?.get(n); return d?.Name ? parseName(d.Name).base : null }
    const want = family(type)
    const same = want && order.find(i => slots[36 + i] && family(id(i)) === want)
    return typeof same === 'number' ? same : -1
  }

  /** После установки показываем клиенту то, что реально лежит на сервере (и ещё раз чуть позже). */
  resyncHotbar () {
    const sync = () => { if (!this.closed && this.ready) { this.syncHotbar(true); this.syncInventory() } }
    sync()
    setTimeout(sync, 600)
  }

  /** Отправляет хотбар Paper -> ClassiCube. force=true шлёт все 9 слотов заново. */
  syncHotbar (force) {
    if (!this.bot?.inventory) return
    if (!this.exts.has('SetHotbar')) {
      if (force && !this.warnedHotbar) {
        this.warnedHotbar = true
        console.log(`[${this.name}] клиент НЕ заявил расширение SetHotbar -> хотбар показать нельзя (его расширения: ${[...this.exts.keys()].join(', ') || 'нет'}). Обновите ClassiCube.`)
      }
      return
    }
    const names = []
    for (let i = 0; i < 9; i++) {
      const item = this.bot.inventory.slots[36 + i]
      const id = this.itemClassic(item)
      names.push(item ? `${item.name}=${id}` : '-')
      if (force || this.hotbar[i] !== id) { this.hotbar[i] = id; this.hotSentAt[i] = Date.now(); this.send(CPE.hotbar(this.wire(id), i, this.wide)) }
    }
    const line = names.join(' | ')
    if (force && line !== this.lastHotLog) { this.lastHotLog = line; console.log(`[${this.name}] хотбар -> ${line}`) }
  }

  /* --- чат Paper -> Classic --- */
  sendChat (text) {
    const clean = ruToLatin(String(text).replace(/§./g, '')).replace(/[^\x20-\x7e]/g, '?')
    for (let i = 0; i < clean.length; i += 64) {
      let part = clean.slice(i, i + 64)
      // оригинальный клиент падает на "&" без цвета и на коде цвета в конце строки
      if (!this.cpe) part = part.replace(/&(?![0-9a-f])/g, '%').replace(/(&[0-9a-f]|&|\s)+$/, '')
      if (part) this.send(P.message(part))
    }
  }
}

module.exports = { Session }