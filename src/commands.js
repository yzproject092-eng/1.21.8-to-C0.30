'use strict'
const { latinToRu } = require('./text/ru')

/** Команды Classic-чата. Возвращают true, если сообщение не нужно отправлять в Paper. */
const COMMANDS = {
  '!ru': s => {
    s.ru = true
    s.sendChat('&aRU rezhim vkljuchen: pishite translitom (privet = привет). !en - vyhod')
    return true
  },
  '!en': s => {
    s.ru = false
    s.sendChat('&aRU rezhim vykljuchen')
    return true
  },
  '.status': s => { s.sendStatus(true, true); return true },
  '!status': s => { s.sendStatus(true, true); return true },
  '!slot': s => { s.showSlot(); return true },
  '!help': s => {
    s.sendChat('&e!ru !en !status !slot | !1..!9 - slot Paper')
    return true
  }
}

// !1..!9 — выбрать слот хотбара Paper
for (let i = 1; i <= 9; i++) COMMANDS['!' + i] = s => s.selectSlot(i - 1)

function handleChat (session, msg) {
  const run = COMMANDS[msg.toLowerCase()]
  if (run) return run(session)
  session.bot.chat(session.ru && !msg.startsWith('/') ? latinToRu(msg) : msg)
}

module.exports = { handleChat, COMMANDS }
