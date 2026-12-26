// ============================================================
//  PvP brain: real Minecraft explosion-damage math for end crystals
//  (same formula the server uses: distance, line-of-sight exposure,
//   armor, armor toughness, Blast Protection, difficulty)
// ============================================================
const { Vec3 } = require('vec3')

const CRYSTAL_POWER = 6 // end crystal explosion power

// [armor points, toughness] per piece
const ARMOR = {
  netherite: { helmet: [3, 3], chestplate: [8, 3], leggings: [6, 3], boots: [3, 3] },
  diamond: { helmet: [3, 2], chestplate: [8, 2], leggings: [6, 2], boots: [3, 2] },
  iron: { helmet: [2, 0], chestplate: [6, 0], leggings: [5, 0], boots: [2, 0] },
  chainmail: { helmet: [2, 0], chestplate: [5, 0], leggings: [4, 0], boots: [1, 0] },
  golden: { helmet: [2, 0], chestplate: [5, 0], leggings: [3, 0], boots: [1, 0] },
  copper: { helmet: [2, 0], chestplate: [4, 0], leggings: [3, 0], boots: [1, 0] },
  leather: { helmet: [1, 0], chestplate: [3, 0], leggings: [2, 0], boots: [1, 0] }
}

// Reads enchantments in every format mineflayer gives us. On 1.21+ the item "components" come
// through raw ({ id: number, level } or { enchantments: [...] }), which the old code couldn't read,
// so the bot thought its Blast Protection armor had NO protection and refused almost every crystal.
let registry = null
function setRegistry (r) { registry = r }
function enchantList (item) {
  let list = []
  try { list = item.enchants } catch (e) {}
  if (!list || (!Array.isArray(list) && typeof list === 'object')) list = (list && (list.enchantments || list.levels)) || []
  if (!Array.isArray(list)) list = Object.entries(list).map(([id, lvl]) => ({ id, lvl }))
  if (!list.length && item.componentMap && item.componentMap.has && item.componentMap.has('enchantments')) {
    const d = item.componentMap.get('enchantments').data
    list = Array.isArray(d) ? d : (d && (d.enchantments || d.levels)) || []
  }
  return list.map(e => {
    let n = e.name
    if (n == null) {
      if (typeof e.id === 'string') n = e.id
      else if (registry && registry.enchantments && registry.enchantments[e.id]) n = registry.enchantments[e.id].name
      else if (registry && registry.enchantmentsArray && registry.enchantmentsArray[e.id]) n = registry.enchantmentsArray[e.id].name
    }
    return { name: String(n || '').replace('minecraft:', ''), lvl: e.lvl ?? e.level ?? 0 }
  })
}
function enchantLevel (item, name) {
  try {
    const e = enchantList(item).find(x => x.name === name)
    return e ? e.lvl : 0
  } catch (err) {
    return 0
  }
}

// armor pieces -> { armor, toughness, epf } (epf = enchantment protection vs explosions)
function armorStats (pieces) {
  let armor = 0
  let toughness = 0
  let epf = 0
  for (const it of pieces) {
    if (!it || !it.name) continue
    if (it.name === 'turtle_helmet') armor += 2
    const m = it.name.match(/^(\w+?)_(helmet|chestplate|leggings|boots)$/)
    if (m && ARMOR[m[1]]) {
      armor += ARMOR[m[1]][m[2]][0]
      toughness += ARMOR[m[1]][m[2]][1]
    }
    epf += 2 * enchantLevel(it, 'blast_protection') + enchantLevel(it, 'protection')
  }
  return { armor, toughness, epf: Math.min(20, epf) }
}

// how much of the entity's body the explosion can "see" (0..1)
function exposure (bot, center, pos, width, height) {
  let seen = 0
  let total = 0
  const half = width / 2
  for (const fx of [0.1, 0.9]) {
    for (const fy of [0.05, 0.5, 0.95]) {
      for (const fz of [0.1, 0.9]) {
        const p = new Vec3(pos.x - half + width * fx, pos.y + height * fy, pos.z - half + width * fz)
        const dir = center.minus(p)
        const dist = dir.norm()
        total++
        if (dist < 0.05) { seen++; continue }
        let hit = null
        try { hit = bot.world.raycast(p, dir.normalize(), dist - 0.05) } catch (e) {}
        if (!hit) seen++
      }
    }
  }
  return seen / total
}

// damage an end crystal exploding at `center` would deal to an entity standing at `pos`
// power: end crystal 6, respawn anchor / bed 5, TNT 4
function crystalDamage (bot, center, pos, { width = 0.6, height = 1.8, armor, difficulty, power = CRYSTAL_POWER } = {}) {
  const diameter = power * 2
  const dist = pos.distanceTo(center) / diameter
  if (dist > 1) return 0
  const impact = (1 - dist) * exposure(bot, center, pos, width, height)
  let dmg = ((impact * impact + impact) / 2) * 7 * diameter + 1

  // difficulty scaling (players only)
  if (difficulty === 'peaceful') dmg = 0
  else if (difficulty === 'easy') dmg = Math.min(dmg / 2 + 1, dmg)
  else if (difficulty === 'hard') dmg *= 1.5

  if (armor) {
    const reduce = Math.min(20, Math.max(armor.armor / 5, armor.armor - dmg / (2 + armor.toughness / 4)))
    dmg *= 1 - reduce / 25
    dmg *= 1 - armor.epf / 25
  }
  return Math.max(0, dmg)
}

// equipment of another entity: [mainhand, offhand, boots, leggings, chestplate, helmet]
function entityArmor (e) {
  const eq = e.equipment || []
  return armorStats([eq[2], eq[3], eq[4], eq[5]])
}

// the bot's own armor slots (5..8 = helmet, chest, legs, boots)
function botArmor (bot) {
  return armorStats([5, 6, 7, 8].map(i => bot.inventory.slots[i]))
}

// ---------------- projectile aiming ----------------
// Simulates the projectile tick by tick (speed, gravity, air drag) and finds the
// pitch that lands on the target. Leads moving targets using their velocity.
//   bow (full charge): speed 3.0   crossbow: 3.15   trident: 2.5   (gravity 0.05, drag 0.99)
// returns the height error at the exact horizontal distance (interpolated between ticks -
// a bow arrow moves 3 blocks per tick, so checking only whole ticks was off by up to a block)
function simulateHit (speed, pitch, groundDist, dy, gravity, drag) {
  let x = 0
  let y = 0
  let vx = Math.cos(pitch) * speed
  let vy = Math.sin(pitch) * speed
  for (let tick = 1; tick < 200; tick++) {
    const px = x
    const py = y
    x += vx
    y += vy
    vx *= drag
    vy = vy * drag - gravity
    if (x >= groundDist) {
      const f = (groundDist - px) / ((x - px) || 1)
      return { yErr: py + (y - py) * f - dy, ticks: tick - 1 + f }
    }
    if (vx < 0.01) break
  }
  return null
}

// best pitch for a straight-ish shot (prefers the FAST flat shot over a slow lob)
function solvePitch (speed, ground, dy, gravity, drag) {
  // the height error goes UP as the pitch goes up (until the lob). The flat shot is the first
  // pitch (from low to high) where the error crosses zero.
  let best = null
  let prev = null
  for (let deg = -70; deg <= 70; deg += 0.5) {
    const r = simulateHit(speed, deg * Math.PI / 180, ground, dy, gravity, drag)
    if (!r) { prev = null; continue }
    const cur = { ...r, deg }
    if (prev && prev.yErr <= 0 && cur.yErr >= 0) { // crossed zero -> the flat solution is in here
      best = Math.abs(prev.yErr) < Math.abs(cur.yErr) ? prev : cur
      break
    }
    if (!best || Math.abs(cur.yErr) < Math.abs(best.yErr)) best = cur // out of range: closest miss
    prev = cur
  }
  if (!best) return null
  // fine-tune around it
  const d0 = best.deg
  for (let deg = d0 - 0.75; deg <= d0 + 0.75; deg += 0.05) {
    const r = simulateHit(speed, deg * Math.PI / 180, ground, dy, gravity, drag)
    if (r && Math.abs(r.yErr) < Math.abs(best.yErr)) best = { ...r, deg }
  }
  best.pitch = best.deg * Math.PI / 180
  return best
}

// from: shooter eye Vec3, target: Vec3 aim point, vel: target velocity per tick (Vec3)
// shooterVel: our own velocity (projectiles inherit it, so strafing used to push shots sideways)
// targetGravity: target is in the air -> it falls during the flight, aim where it lands
function aimProjectile (from, target, vel, { speed = 3, gravity = 0.05, drag = 0.99, shooterVel = null, inAir = false } = {}) {
  const sv = shooterVel || { x: 0, y: 0, z: 0 }
  let aimAt = target
  let best = null
  for (let iter = 0; iter < 5; iter++) { // re-lead with the flight time until it settles
    const dx = aimAt.x - from.x
    const dz = aimAt.z - from.z
    const dy = aimAt.y - from.y
    best = solvePitch(speed, Math.hypot(dx, dz), dy, gravity, drag)
    if (!best) return null
    const tt = best.ticks
    // relative motion: where the target will be minus how far OUR velocity carries the shot
    let fallY = 0
    if (inAir) { let v = vel.y; for (let i = 0; i < Math.round(tt); i++) { fallY += v; v = (v - 0.08) * 0.98 } }
    const next = target.offset((vel.x - sv.x) * tt, Math.max(-3, fallY) - sv.y * tt * 0.5, (vel.z - sv.z) * tt)
    const moved = next.distanceTo(aimAt)
    aimAt = next
    if (moved < 0.05) break
  }
  const dx = aimAt.x - from.x
  const dz = aimAt.z - from.z
  best = solvePitch(speed, Math.hypot(dx, dz), aimAt.y - from.y, gravity, drag) || best
  best.yaw = Math.atan2(-dx, -dz) // mineflayer yaw convention
  return best
}

module.exports = { crystalDamage, entityArmor, botArmor, armorStats, aimProjectile, setRegistry, enchantList }
