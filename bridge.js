'use strict'
// Точка входа: вся логика разложена по модулям в ./src
const bridge = require('./src/bridge')

module.exports = bridge
if (require.main === module) bridge.startBridge()
