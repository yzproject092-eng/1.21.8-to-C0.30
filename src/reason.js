'use strict'

/** Причина кика (строка JSON или NBT из 1.20.3+) -> обычный текст. */
function reasonText (r) {
  try {
    if (typeof r === 'string') { try { r = JSON.parse(r) } catch { return r } }
    if (r && typeof r === 'object' && r.type && r.value !== undefined) r = require('prismarine-nbt').simplify(r)
    const walk = c => {
      if (c == null) return ''
      if (typeof c !== 'object') return String(c)
      if (Array.isArray(c)) return c.map(walk).join('')
      let t = c.text ?? c.translate ?? ''
      if (c.with) t += ' ' + walk(c.with)
      if (c.extra) t += walk(c.extra)
      return t
    }
    return walk(r) || JSON.stringify(r)
  } catch { return 'unknown reason' }
}

module.exports = { reasonText }
