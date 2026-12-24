'use strict'
const { latinToRu } = require('./text/ru')
const items = require('./items')

/** Команды Classic-чата. Возвращают true, если сообщение не нужно отправлять в Paper. */
const COMMANDS = {
  '!ru': s => {
    s.ru = true
    s.sendChat('&aRU mode on: type in translit, it is sent in Russian. !en - exit')
    return true
  },
  '!en': s => {
    s.ru = false
    s.sendChat('&aRU mode off')
    return true
  },
  '.status': s => { s.sendStatus(true, true); return true },
  '!status': s => { s.sendStatus(true, true); return true },
  '!slot': s => { s.showSlot(); return true },
  '!craft': (s, args) => { items.craft(s, args); return true },
  '!off': (s, args) => { items.swapOffhand(s, args); return true },
  '!wear': s => {
    if (!items.wearHeld(s)) s.sendChat('&cYou are not holding armor')
    return true
  },
  '!help': s => {
    s.sendChat('&e!ru !en !status !slot | !1..!9 - Paper slot')
    s.sendChat('&e!craft name [n] | !off [1-9] | !wear (or right click)')
    return true
  }
}

// !1..!9 — выбрать слот хотбара Paper
for (let i = 1; i <= 9; i++) COMMANDS['!' + i] = s => s.selectSlot(i - 1)

function handleChat (session, msg) {
  const [cmd, ...args] = msg.trim().split(/\s+/)
  const name = cmd.toLowerCase()
  // аргументы есть только у !craft и !off; "!help me" и т.п. уходит в чат Paper как раньше
  const run = Object.hasOwn(COMMANDS, name) && (!args.length || COMMANDS[name].length > 1) && COMMANDS[name]
  if (run) return run(session, args)
  session.bot.chat(session.ru && !msg.startsWith('/') ? latinToRu(msg) : msg)
}

module.exports = { handleChat, COMMANDS }
