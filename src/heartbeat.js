'use strict'
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const { CFG } = require('./config')

/* ------------------------- ClassiCube heartbeat / MPPass ------------------------- */

/** MPPass, который трекер выдаёт клиенту: md5(salt + username), hex в нижнем регистре. */
function calcMppass (salt, name) {
  return crypto.createHash('md5').update(String(salt) + String(name), 'utf8').digest('hex')
}

/** Пустой mppass и "none" означают "без авторизации"; (none) шлют некоторые клиенты. */
function isMppassNone (mppass) {
  const s = String(mppass || '').trim()
  return !s || /^\(?none\)?$/i.test(s)
}

function mppassMatches (salt, name, mppass) {
  const got = String(mppass || '').trim().toLowerCase()
  if (!salt || isMppassNone(got)) return false
  const want = calcMppass(salt, name)
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))
}

/** Параметры heartbeat для classicube.net (GET или POST, нам хватает GET). */
function heartbeatQuery (o) {
  return new URLSearchParams({
    name: o.name,
    port: String(o.port),
    users: String(o.users | 0),
    max: String(o.max),
    public: o.public ? 'true' : 'false',
    version: '7',
    salt: o.salt,
    software: o.software
  })
}

/** Трекер отвечает URL вида https://www.classicube.net/server/play/<hash>/ или JSON с ошибкой. */
function parseHeartbeat (body) {
  const text = String(body || '').trim()
  if (/^https?:\/\//i.test(text)) {
    const url = text.split(/\s+/)[0]
    const m = /\/play\/([^/?#]+)/i.exec(url)
    return { ok: true, url, hash: m ? m[1] : '' }
  }
  let error = text || 'пустой ответ'
  try {
    const j = JSON.parse(text)
    if (Array.isArray(j.errors)) error = j.errors.map(e => Array.isArray(e) ? e.join(' ') : String(e)).join('; ')
  } catch {}
  error = error.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
  return { ok: false, error: error || 'неизвестная ошибка' }
}

function httpGetText (url, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.get(url, {
      headers: {
        Host: url.host,
        'User-Agent': 'PaperBridge/0.1 (ClassiCube heartbeat)',
        Accept: 'text/plain, application/json'
      }
    }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', d => { if (body.length < 16384) body += d })
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`))
        resolve(body)
      })
    })
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/** Имя ядра и версия из server list ping, например "Paper 1.21.8" или "Purpur 1.21.8". */
async function pingSoftware (host = CFG.mcHost, port = CFG.mcPort, timeout = 5000) {
  let timer
  try {
    const r = await Promise.race([
      require('minecraft-protocol').ping({ host, port, closeTimeout: timeout }),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('ping timeout')), timeout) })
    ])
    return String(r?.version?.name || '').replace(/§./g, '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64)
  } catch {
    return '' // Paper ещё не запущен или не отвечает
  } finally { clearTimeout(timer) }
}

class Heartbeat {
  constructor (br, opts = {}) {
    this.br = br
    this.name = String(opts.name || CFG.serverName).slice(0, 64)
    // явно заданное имя (opts или SOFTWARE) важнее; иначе спрашиваем у сервера
    const fixed = opts.software || process.env.SOFTWARE
    this.software = String(fixed || CFG.software).slice(0, 64)
    this.ping = fixed ? null : opts.ping || pingSoftware
    this.port = opts.port || CFG.heartbeatPort || CFG.listenPort
    this.max = opts.max || CFG.maxPlayers
    this.public = opts.public ?? CFG.heartbeatPublic
    this.interval = Math.max(10, opts.interval || CFG.heartbeatInterval) * 1000
    this.url = opts.url || CFG.heartbeatUrl
    this.salt = opts.salt || CFG.salt
    this.timer = null
    this.stopped = true
    this.lastUrl = ''
    this.lastError = ''
  }

  start () {
    if (!this.stopped) return
    this.stopped = false
    console.log(`[heartbeat] ${this.name} | ${this.software} | port ${this.port} | public=${this.public} | каждые ${this.interval / 1000}с`)
    this.beat()
  }

  stop () {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = null
  }

  async beat () {
    if (this.stopped) return
    if (this.ping) {
      const core = await this.ping()
      if (core && core !== this.software) {
        this.software = core
        console.log(`[heartbeat] ядро сервера: ${core}`)
      }
      if (this.stopped) return
    }
    const u = new URL(this.url)
    u.search = heartbeatQuery({
      name: this.name, port: this.port, users: this.br.sessions?.size || 0,
      max: this.max, public: this.public, salt: this.salt, software: this.software
    }).toString()
    try {
      const r = parseHeartbeat(await httpGetText(u))
      if (r.ok) {
        if (r.url !== this.lastUrl) {
          this.lastUrl = r.url
          this.lastError = ''
          console.log(`[heartbeat] сервер в списке ClassiCube: ${r.url}`)
        }
      } else if (r.error !== this.lastError) {
        this.lastError = r.error
        console.warn(`[heartbeat] ошибка: ${r.error}`)
      }
    } catch (e) {
      if (e.message !== this.lastError) {
        this.lastError = e.message
        console.warn(`[heartbeat] ${e.message}`)
      }
    }
    if (!this.stopped) this.timer = setTimeout(() => this.beat(), this.interval)
  }
}

module.exports = {
  calcMppass, isMppassNone, mppassMatches, heartbeatQuery,
  parseHeartbeat, httpGetText, pingSoftware, Heartbeat
}
