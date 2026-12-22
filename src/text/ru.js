'use strict'
/*
 * Русский язык в чате Classic (CP437): показ латиницей и ввод транслитом.
 */

const RU = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'j', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ъ: '"', ы: 'y', ь: "'", э: 'e`', ю: 'yu', я: 'ya'
}
const RU_ALIASES = { c: 'ц', x: 'кс', w: 'в', q: 'к' } // лишние латинские буквы при наборе
const RU_REV = new Map()
for (const [cyr, lat] of Object.entries(RU)) if (!RU_REV.has(lat.toLowerCase())) RU_REV.set(lat.toLowerCase(), cyr)
for (const [lat, cyr] of Object.entries(RU_ALIASES)) if (!RU_REV.has(lat)) RU_REV.set(lat, cyr)
const RU_MAXLEN = Math.max(...[...RU_REV.keys()].map(k => k.length))
const isUpper = ch => ch !== ch.toLowerCase()

/** Русский текст -> латиница (для показа в Classic). */
function ruToLatin (text) {
  let out = ''
  for (const ch of String(text)) {
    const lat = RU[ch.toLowerCase()]
    if (lat === undefined) { out += ch; continue }
    out += isUpper(ch) ? lat[0].toUpperCase() + lat.slice(1) : lat
  }
  return out
}

/** Текст, набранный латиницей -> русский ("privet" -> "привет"). Цвета &a и т.п. не трогает. */
function latinToRu (text) {
  const s = String(text)
  let out = ''
  for (let i = 0; i < s.length;) {
    if (s[i] === '&' && /[0-9a-fA-F]/.test(s[i + 1] || '')) { out += s.slice(i, i + 2); i += 2; continue }
    let done = false
    for (let n = Math.min(RU_MAXLEN, s.length - i); n >= 1 && !done; n--) {
      const cyr = RU_REV.get(s.substr(i, n).toLowerCase())
      if (cyr === undefined) continue
      out += isUpper(s[i]) ? cyr[0].toUpperCase() + cyr.slice(1) : cyr
      i += n; done = true
    }
    if (!done) out += s[i++]
  }
  return out
}

module.exports = { RU, RU_ALIASES, RU_REV, ruToLatin, latinToRu }
