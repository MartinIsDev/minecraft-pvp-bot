// Fix for Minecraft 26.3 servers: the server kicks any client that sends two
// position packets without a "client tick end" packet in between
// ("Invalid move player packet received"). Real clients send tick_end every
// game tick; mineflayer doesn't. So after every move packet we send one.
// See https://github.com/PrismarineJS/mineflayer/issues/4189
const MOVE_PACKETS = new Set(['position', 'position_look', 'look', 'flying'])

function patchMovePackets (bot) {
  const write = bot._client.write.bind(bot._client)
  bot._client.write = (name, params) => {
    const result = write(name, params)
    if (MOVE_PACKETS.has(name) && bot._client.state === 'play') {
      try { write('tick_end', {}) } catch (e) { /* older versions don't have it */ }
    }
    return result
  }
}

module.exports = { patchMovePackets }
