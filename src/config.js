'use strict'
const crypto = require('crypto')
const path = require('path')

/** Случайная соль 16 символов (base62) для heartbeat/MPPass. */
function randomSalt () {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from(crypto.randomBytes(16), b => alphabet[b % alphabet.length]).join('')
}

const CFG = {
  listenPort: +process.env.LISTEN_PORT || 25566, // сюда заходит Classic-клиент
  listenHost: process.env.LISTEN_HOST || '0.0.0.0', // классический трекер понимает только IPv4
  mcHost: process.env.MC_HOST || '127.0.0.1', //     Paper
  mcPort: +process.env.MC_PORT || 25565,
  version: process.env.MC_VERSION || '1.21.8',
  password: process.env.BRIDGE_PASSWORD || '', //    пароль в поле Mppass клиента (пусто = без пароля)
  httpPort: +process.env.HTTP_PORT || 8080, //        раздача default.zip
  textureUrl: process.env.TEXTURE_URL || '', //       публичный URL текстурпака (<=128 символов); пусто = авто

  serverName: process.env.SERVER_NAME || '1.21.8 in c0.30', // имя в списке ClassiCube и в F3
  motd: process.env.MOTD || 'Paper 1.21.8 -> Classic c0.30',
  software: process.env.SOFTWARE || 'Paper', //       колонка "Software" в списке серверов

  heartbeat: process.env.HEARTBEAT !== '0', //        HEARTBEAT=0 выключает публикацию
  heartbeatUrl: process.env.HEARTBEAT_URL || 'https://www.classicube.net/server/heartbeat/',
  heartbeatPort: +process.env.HEARTBEAT_PORT || 0, // 0 = LISTEN_PORT (нужен при пробросе порта)
  heartbeatPublic: process.env.HEARTBEAT_PUBLIC !== '0',
  heartbeatInterval: +process.env.HEARTBEAT_INTERVAL || 45, // секунд, трекер ждёт heartbeat регулярно
  maxPlayers: +process.env.MAX_PLAYERS || 20,
  salt: process.env.MPPASS_SALT || randomSalt(), //  общий секрет с classicube.net
  verifyMppass: process.env.MPPASS_VERIFY !== '0', // проверять MD5(salt + ник)

  viewDistance: 6, //                                 радиус прогрузки чанков ботом (меньше = легче серверу)
  edgeMargin: 24, //                                  ближе к краю окна -> перезагрузка мира
  autoDefend: process.env.AUTO_DEFEND !== '0', //     автоатака враждебных мобов рядом
  autoAttackRange: +process.env.AUTO_ATTACK_RANGE || 4, // радиус автоатаки, блоков
  showTab: process.env.SHOW_TAB !== '0', //            off = не отправлять список игроков (TAB)
  // HackControl: что разрешаем Classic-клиенту. NoClip/Speed по умолчанию запрещены.
  hackFly: process.env.HACK_FLY === '1',
  hackNoclip: process.env.HACK_NOCLIP === '1',
  hackSpeed: process.env.HACK_SPEED === '1',
  hackRespawn: process.env.HACK_RESPAWN !== '0',
  hackThirdPerson: process.env.HACK_THIRD_PERSON !== '0',
  jumpHeight: +process.env.JUMP_HEIGHT || 1.25 // как в Paper; 0 = дефолт клиента
}

const TEX_FILE = process.env.TEXTURE_FILE || path.join(__dirname, '..', 'default.zip')

module.exports = { CFG, randomSalt, TEX_FILE }
