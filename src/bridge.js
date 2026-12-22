'use strict'
const http = require('http')
const net = require('net')
const fs = require('fs')
const { CFG, TEX_FILE } = require('./config')
const { buildStateMap } = require('./blocks/palette')
const { buildLevelRaw, computeOrigin } = require('./world')
const { ruToLatin, latinToRu } = require('./text/ru')
const { pushOut } = require('./physics')
const { reasonText } = require('./reason')
const { calcMppass, mppassMatches, isMppassNone, parseHeartbeat, Heartbeat } = require('./heartbeat')
const { SX, SY, SZ } = require('./protocol')
const { Session } = require('./session')

/* ------------------------- запуск ------------------------- */
function startBridge (opts = {}) {
  const mcData = opts.mcData || require('minecraft-data')(CFG.version)
  const br = {
    mcData,
    sessions: new Set(),
    stateMap: buildStateMap(mcData),
    itemId (name) { const b = mcData.blocksByName[name]; return b ? this.stateMap[b.defaultState] : this.stateMap.names?.get(name) },
    createBot: opts.createBot || (o => require('mineflayer').createBot(o))
  }
  if (opts.http !== false) {
    const web = http.createServer((req, res) => {
      console.log(`[texture] http ${req.method} ${req.url} от ${req.socket.remoteAddress}`)
      if (!fs.existsSync(TEX_FILE)) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(TEX_FILE).size })
      fs.createReadStream(TEX_FILE).pipe(res)
    })
    web.on('error', e => console.warn('[texture] http:', e.message))
    web.listen(opts.httpPort ?? CFG.httpPort)
  }
  const server = net.createServer(sock => {
    const session = new Session(sock, br)
    br.sessions.add(session)
    sock.on('close', () => br.sessions.delete(session))
  })
  server.on('close', () => br.heartbeat?.stop())
  server.listen(opts.port ?? CFG.listenPort, opts.host ?? CFG.listenHost, () => {
    const port = server.address().port
    console.log(`Classic bridge on :${port} -> ${CFG.mcHost}:${CFG.mcPort} (${CFG.version})`)
    console.log(`MPPass: ${CFG.verifyMppass ? 'проверка включена' : 'проверка выключена'}, mppass "none" разрешён`)
    if (opts.heartbeat !== false) {
      const hbOpts = typeof opts.heartbeat === 'object' ? opts.heartbeat : {}
      br.heartbeat = new Heartbeat(br, { ...hbOpts, port: hbOpts.port || CFG.heartbeatPort || port })
      br.heartbeat.start()
    }
  })
  return server
}

module.exports = {
  ruToLatin, latinToRu, pushOut, reasonText, startBridge, buildStateMap, buildLevelRaw, computeOrigin,
  calcMppass, mppassMatches, isMppassNone, parseHeartbeat, Heartbeat,
  SX, SY, SZ
}
