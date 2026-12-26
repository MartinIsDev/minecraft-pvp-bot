// ============================================================
//  Minecraft PvP bot for YOUR OWN Minecraft server
//  - auto totem (re-equips the off-hand totem the instant it pops)
//  - places obsidian + end crystals next to the target and blows them up
//  - aggressive melee: jump crits, W-tap, circle strafing, axe vs shields
//  - eats golden apples when low
//  Commands (from the owner in chat):  !fight <name>  !fight  !stop
//                                      !follow  !come  !kit  !status
// ============================================================
const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder')
const armorManager = require('mineflayer-armor-manager')
const { Vec3 } = require('vec3')
const cfg = require('./config')
const { patchMovePackets } = require('./move-fix')
const { crystalDamage, entityArmor, botArmor, aimProjectile, setRegistry, enchantList } = require('./pvp-brain')
const builder = require('./builder')

const OWNER_SET = cfg.owner && cfg.owner !== 'PUT_YOUR_MINECRAFT_NAME_HERE'

// settings changed in game (like !style) are saved here so they survive restarts
const SETTINGS_FILE = require('path').join(__dirname, cfg.guard ? 'settings-guards.json' : 'settings.json')
const STYLES = cfg.styles ? ['auto', ...cfg.styles] : ['auto', 'crystal', 'anchor', 'bed', 'mace', 'sword', 'axe', 'spear', 'bow', 'crossbow', 'trident', 'uhc', 'pot']
let settings = { style: cfg.style || 'auto' }
try { settings = { ...settings, ...JSON.parse(require('fs').readFileSync(SETTINGS_FILE, 'utf8')) } } catch (e) {}
if (!STYLES.includes(settings.style)) settings.style = 'auto'
function saveSettings () {
  try { require('fs').writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)) } catch (e) {}
}

const bot = mineflayer.createBot({
  host: cfg.host,
  port: cfg.port,
  username: cfg.username,
  auth: cfg.auth,
  version: cfg.version || false
})
patchMovePackets(bot) // needed for 26.3 servers
bot.loadPlugin(pathfinder)
bot.loadPlugin(armorManager)

// ---------------- state ----------------
let mode = 'idle' // idle | fight | follow
let targetName = null
let targetId = null // set when fighting a mob instead of a player
let huntKind = null // 'mobs' (!fight entities) or 'everything' (!kill): fight one target after another
let lastScan = 0
let doitBusy = false // !doit is mining / eating
let lastDoitThink = 0
let lastEatTry = 0
const badOres = new Map() // "x,y,z" -> time we gave up on it
const MOB_TYPES = new Set(['hostile', 'mob', 'animal', 'ambient', 'water_creature', 'passive'])
const SPARE = new Set(['villager', 'wandering_trader', 'iron_golem', 'copper_golem', 'snow_golem',
  'allay', 'wolf', 'cat', 'parrot']) // never attacked by !fight entities
const HOSTILE_EXTRA = new Set(['slime', 'magma_cube', 'phantom', 'ghast', 'shulker', 'hoglin'])
const DONT_PROVOKE = new Set(['enderman', 'zombified_piglin', 'piglin']) // !doit leaves these alone
const PICKAXES = ['netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'golden_pickaxe', 'wooden_pickaxe']
// Items the bot always keeps; everything else is "loot" it can drop
const KEEP_EXACT = new Set(['totem_of_undying', 'end_crystal', 'obsidian', 'golden_apple', 'enchanted_golden_apple',
  'mace', 'wind_charge', 'shield', 'elytra', 'ender_pearl', 'respawn_anchor', 'glowstone',
  'bow', 'crossbow', 'trident', 'arrow', 'spectral_arrow', 'tipped_arrow', 'cobweb', 'lava_bucket',
  'water_bucket', 'bucket', 'splash_potion'])
const KEEP_SUFFIX = ['_sword', '_axe', '_pickaxe', '_helmet', '_chestplate', '_leggings', '_boots', '_spear', '_bed']
// Junk gets dropped first
const JUNK = new Set(['cobblestone', 'cobbled_deepslate', 'dirt', 'gravel', 'netherrack', 'rotten_flesh', 'bone',
  'string', 'granite', 'diorite', 'andesite', 'tuff', 'sand', 'flint', 'spider_eye', 'gunpowder',
  'stick', 'wheat_seeds', 'poisonous_potato', 'calcite', 'basalt', 'blackstone'])
let lastLootCheck = 0
let tossing = false
let maceActive = false
let lastMace = 0
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chorus_fruit',
  'golden_apple', 'enchanted_golden_apple', 'suspicious_stew']) // gapples are saved for fights
let chasing = false
let busy = false // swapping items / placing crystals
let eating = false
let lostSince = 0
let lastAttack = 0
let lastCrystalHit = 0
let lastCrystalPlace = 0
let lastGapple = 0
let noSprintUntil = 0
let strafeDir = 1
let strafeSwitchAt = 0
let totemPops = 0
const lastSwing = new Map() // entityId -> time they last swung

const SWORDS = ['netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword']
const AXES = ['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe']

const LINES = {
  start: ['Blood for the Blood God!', 'You picked the wrong fight.', 'Time to farm some potatoes... and you.', 'Let\'s go.'],
  pop: ['Technoblade never dies!', 'Nice try.', 'That\'s one totem. I have more.', 'Not even close.'],
  kill: ['GG. Skill issue.', 'Blood for the Blood God!', 'Sit.', 'Another one for the collection.'],
  died: ['...I\'ll be back.', 'Lag.', 'You got lucky.']
}

// ---------------- helpers ----------------
const LOG_FILE = require('path').join(__dirname, 'bot.log')
const log = (...a) => {
  const line = [new Date().toLocaleTimeString(), `[${cfg.username}]`, ...a].join(' ')
  console.log(line)
  try { require('fs').appendFileSync(LOG_FILE, line + '\n') } catch (e) {}
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
const items = () => bot.inventory.items()
const has = (name) => items().some(i => i.name === name)
const countOf = (name) => items().filter(i => i.name === name).reduce((a, i) => a + i.count, 0)
const findItem = (names) => { for (const n of names) { const it = items().find(i => i.name === n); if (it) return it } return null }
const isCrystal = (e) => e && (e.name === 'end_crystal' || e.name === 'ender_crystal')
const eye = () => bot.entity.position.offset(0, 1.62, 0)

let lastSay = 0
function say (msg) {
  log('says:', msg)
  if (!cfg.trashTalk || Date.now() - lastSay < 1500) return
  lastSay = Date.now()
  bot.chat(msg)
}

// All inventory clicks go through one queue so they never collide
let invChain = Promise.resolve()
function invLock (fn) {
  const run = invChain.then(fn, fn)
  invChain = run.catch(() => {})
  return run
}

async function holdItem (item) {
  if (!item) return false
  if (bot.heldItem && bot.heldItem.name === item.name) return true
  await invLock(() => bot.equip(item, 'hand'))
  return true
}

function isAir (pos) {
  const b = bot.blockAt(pos)
  return !!b && (b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air')
}

// Is any entity (player, mob, crystal...) inside the box min..max ?
// (crystals can't spawn where ANY entity is; blocks can't go where a player/mob is)
const NOT_SOLID_ENTITY = new Set(['item', 'experience_orb', 'arrow', 'spectral_arrow', 'trident', 'snowball', 'wind_charge',
  'breeze_wind_charge', 'potion', 'splash_potion', 'egg', 'ender_pearl', 'area_effect_cloud', 'marker', 'interaction'])
function entityInBox (min, max) {
  for (const e of Object.values(bot.entities)) {
    if (!e.position || NOT_SOLID_ENTITY.has(e.name)) continue
    const w = (e.width || 0.6) / 2
    const h = e.height || 1.8
    const p = e.position
    if (p.x - w < max.x && p.x + w > min.x &&
        p.z - w < max.z && p.z + w > min.z &&
        p.y < max.y && p.y + h > min.y) return true
  }
  return false
}

function findPlayerKey (name) {
  if (!name) return null
  return Object.keys(bot.players).find(k => k.toLowerCase() === name.toLowerCase()) || null
}

function ownerEntity () {
  if (!OWNER_SET) return null
  const key = findPlayerKey(cfg.owner)
  return key && bot.players[key].entity ? bot.players[key].entity : null
}

const isOwner = (e) => OWNER_SET && e.type === 'player' && e.username &&
  e.username.toLowerCase() === cfg.owner.toLowerCase()

// Line of sight: no solid block between the bot's eyes and the entity
function canSee (e) {
  try {
    const from = eye()
    const to = e.position.offset(0, (e.height || 1) * 0.8, 0)
    const dir = to.minus(from)
    const dist = dir.norm()
    if (dist > 48) return false
    return !bot.world.raycast(from, dir.normalize(), dist)
  } catch (err) {
    return true
  }
}

function getTarget () {
  if (targetId !== null) return bot.entities[targetId] || null
  const key = findPlayerKey(targetName)
  const p = key && bot.players[key]
  return p && p.entity ? p.entity : null
}

// ---------------- AUTO TOTEM ----------------
let totemBusy = false
async function ensureTotem () {
  if (totemBusy || !bot.entity) return
  const off = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]
  if (off && off.name === 'totem_of_undying') return
  const totem = items().find(i => i.name === 'totem_of_undying')
  if (!totem) return
  totemBusy = true
  try {
    await invLock(() => bot.equip(totem, 'off-hand'))
    log(`Totem equipped (${countOf('totem_of_undying')} left in inventory)`)
  } catch (e) {
    log('Totem equip failed:', e.message)
  } finally {
    totemBusy = false
  }
}

// Entity status 35 = "totem of undying used"
bot._client.on('entity_status', (packet) => {
  if (!bot.entity || packet.entityId !== bot.entity.id || packet.entityStatus !== 35) return
  totemPops++
  log(`TOTEM POPPED! (pop #${totemPops}) - re-equipping`)
  say(pick(LINES.pop))
  setTimeout(ensureTotem, 0)
  setTimeout(ensureTotem, 60) // the inventory update can arrive a tick later
})

// ---------------- HEALING ----------------
async function eatGapple () {
  const food = findItem(['enchanted_golden_apple', 'golden_apple'])
  if (!food) return
  lastGapple = Date.now()
  return eatItem(food)
}

// Best normal food in the inventory (most hunger points), skipping bad food and gapples
function bestFood () {
  const foods = bot.registry.foodsByName || {}
  let best = null
  for (const it of items()) {
    const f = foods[it.name]
    if (!f || BAD_FOOD.has(it.name)) continue
    if (!best || f.foodPoints > foods[best.name].foodPoints) best = it
  }
  return best
}

// Eat when hungry (food bar at 7 drumsticks or less) - used outside of fights
function maybeEatFood () {
  const now = Date.now()
  if (eating || busy || doitBusy || bot.food > 14 || now - lastEatTry < 3000) return false
  lastEatTry = now
  const food = bestFood()
  if (!food) return false
  const s = safeToEat()
  if (!s.safe) { logUnsafe(s.why); return false } // try again in a few seconds
  log(`Hungry (${bot.food}/20), eating ${food.name}`)
  eatItem(food)
  return true
}

// ---------------- LOOT ----------------
function isKeeper (it) {
  if (KEEP_EXACT.has(it.name) || KEEP_SUFFIX.some(s => it.name.endsWith(s))) return true
  if (it === buildBlockItem()) return true // always keep one stack of blocks for bridging / traps
  const foods = bot.registry.foodsByName || {}
  return !!foods[it.name] && !BAD_FOOD.has(it.name) // keep good food
}

function lootItems () {
  // junk first, then the rest of the loot
  return items().filter(it => !isKeeper(it))
    .sort((a, b) => (JUNK.has(b.name) ? 1 : 0) - (JUNK.has(a.name) ? 1 : 0))
}

// Toss loot (toward the owner if they're close, so they can pick it up)
async function dropLoot (all) {
  if (tossing) return
  tossing = true
  try {
    const owner = ownerEntity()
    if (owner && owner.position.distanceTo(bot.entity.position) < 8) {
      await bot.lookAt(owner.position.offset(0, 1.2, 0), true)
    }
    for (const it of lootItems()) {
      if (!all && bot.inventory.emptySlotCount() >= cfg.minFreeSlots + 2) break
      await invLock(() => bot.tossStack(it))
      log(`Dropped ${it.count}x ${it.name}`)
      await sleep(150)
    }
  } catch (e) {
    log('Drop failed:', e.message)
  } finally {
    tossing = false
  }
}

// ---------------- NEEDED RESOURCES ----------------
// Sees obsidian / crystals / etc. on the ground and is low on them -> go grab it.
// No space? Drop loot first, then extra totems (above cfg.keepTotems), to make room.
let collecting = false
let lastCollectCheck = 0

function stillNeeds (name) {
  const want = cfg.needs && cfg.needs[name]
  return !!want && countOf(name) < want
}

// a free slot, or a stack of the same item that isn't full yet
function hasRoomFor (name) {
  if (bot.inventory.emptySlotCount() > 0) return true
  return items().some(i => i.name === name && i.count < i.stackSize)
}

async function makeRoom (forName) {
  // 1. loot / junk
  const loot = lootItems()
  if (loot.length) {
    await invLock(() => bot.tossStack(loot[0]))
    log(`Made room for ${forName}: dropped ${loot[0].count}x ${loot[0].name}`)
    return true
  }
  // 2. way more of something than it needs (e.g. 190 crystals from several kits)
  const extra = excessStack(forName)
  if (extra) {
    await invLock(() => bot.tossStack(extra))
    log(`Made room for ${forName}: dropped ${extra.count}x extra ${extra.name}`)
    return true
  }
  // 3. room for something important (totems, anchors, potions...) -> lose a low-value item
  const IMPORTANT = new Set(['totem_of_undying', 'respawn_anchor', 'glowstone', 'end_crystal', 'obsidian',
    'splash_potion', 'enchanted_golden_apple', 'golden_apple', 'wind_charge'])
  const LOW_VALUE = ['cobblestone', 'cobweb', 'red_bed', 'white_bed', 'crossbow', 'netherite_spear', 'cooked_beef', 'netherite_pickaxe']
  if (IMPORTANT.has(forName)) {
    for (const n of LOW_VALUE) {
      const it = items().find(i => i.name === n || (n.endsWith('_bed') && i.name.endsWith('_bed')))
      if (!it) continue
      await invLock(() => bot.tossStack(it))
      log(`Made room for ${forName}: dropped ${it.count}x ${it.name}`)
      return true
    }
  }
  // 4. extra totems
  const totems = items().filter(i => i.name === 'totem_of_undying')
  if (forName !== 'totem_of_undying' && IMPORTANT.has(forName) && totems.length > cfg.keepTotems) {
    await invLock(() => bot.tossStack(totems[0]))
    log(`Made room for ${forName}: dropped a spare totem (${totems.length - 1} left)`)
    return true
  }
  return false
}

// a whole stack it can lose and still have everything it needs
function excessStack (forName) {
  for (const [name, want] of Object.entries(cfg.needs || {})) {
    if (name === forName || name === 'totem_of_undying') continue
    const stacks = items().filter(i => i.name === name).sort((a, b) => a.count - b.count)
    if (!stacks.length) continue
    const total = stacks.reduce((a, i) => a + i.count, 0)
    if (total - stacks[0].count >= want) return stacks[0]
  }
  return null
}

// drop extra stacks until there are `slots` free slots (used before a kit so nothing gets lost)
async function freeSlots (slots) {
  for (let i = 0; i < 10 && bot.inventory.emptySlotCount() < slots; i++) {
    const s = lootItems()[0] || excessStack('')
    if (!s) break
    await invLock(() => bot.tossStack(s))
    await sleep(250)
  }
}

const noRoomFor = new Map() // item name -> don't try picking it up again until (ms)
function maybeCollectNeeded () {
  const now = Date.now()
  if (collecting || tossing || busy || eating || doitBusy || targetId !== null || now - lastCollectCheck < 1000) return false
  lastCollectCheck = now
  const me = bot.entity.position
  const drop = bot.nearestEntity(e => {
    if (e.name !== 'item' || e.position.distanceTo(me) > 16) return false
    const it = e.getDroppedItem && e.getDroppedItem()
    return it && stillNeeds(it.name) && !(noRoomFor.get(it.name) > now)
  })
  if (!drop) return false
  const it = drop.getDroppedItem()
  collecting = true
  ;(async () => {
    try {
      // free up ONE slot, then wait for the inventory to update before checking again
      if (!hasRoomFor(it.name)) {
        if (!(await makeRoom(it.name))) {
          noRoomFor.set(it.name, Date.now() + 60000) // don't keep trying (and spamming) for a minute
          log(`No room for ${it.name} and nothing to drop - leaving it`)
          return
        }
        await sleep(600)
        if (!hasRoomFor(it.name)) return // try again on the next check
      }
      log(`Picking up ${it.count}x ${it.name}`)
      const p = drop.position
      await withTimeout(bot.pathfinder.goto(new goals.GoalNear(p.x, p.y, p.z, 0.5)), 8000)
    } catch (e) {
      log('Pickup failed:', e.message)
    } finally {
      collecting = false
    }
  })()
  return true
}

function maybeDropLoot () {
  const now = Date.now()
  if (tossing || busy || eating || doitBusy || targetId !== null || now - lastLootCheck < 2000) return
  lastLootCheck = now
  if (bot.inventory.emptySlotCount() < cfg.minFreeSlots && lootItems().length) {
    log('Inventory almost full, dropping loot')
    dropLoot(false)
  }
}

// ---------------- SAFE HEALING ----------------
// Eating takes ~1.6 s and you can't fight while doing it. Only start if no threat
// can reach us before we'd finish.
const RANGED_MOBS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'ghast', 'witch', 'drowned', 'breeze', 'shulker'])
const EAT_TICKS = 34

function threatsNearby () {
  const me = bot.entity.position
  const list = []
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || isOwner(e) || e.position.distanceTo(me) > 24) continue
    const isTarget = targetId !== null ? e.id === targetId : (e.type === 'player' && e.username === targetName)
    if (isTarget || isThreat(e)) list.push(e)
  }
  return list
}

// { safe, why } - can we eat right now without getting hit?
function safeToEat () {
  const me = bot.entity.position
  for (const e of threatsNearby()) {
    const d = e.position.distanceTo(me)
    const seesUs = canSee(e)
    if (RANGED_MOBS.has(e.name) && seesUs && d < 16) return { safe: false, why: `${e.name} can shoot me` }
    if (e.type === 'player') {
      const held = e.equipment && e.equipment[0] ? e.equipment[0].name : ''
      if ((held === 'bow' || held === 'crossbow' || held === 'trident') && seesUs && d < 30) return { safe: false, why: `${e.username} has a ${held}` }
    }
    // stuck in our trap? (all 4 sides blocked at feet level)
    const feet = e.position.floored()
    const trapped = SIDES.every(s => !replaceable(feet.plus(s)))
    if (trapped && d > 3.5) continue
    // how long until they can hit us?
    const tr = tracks.get(e.id)
    const speed = Math.max(tr ? Math.hypot(tr.vel.x, tr.vel.z) : 0, e.type === 'player' ? 0.28 : 0.23) // blocks per tick
    let ticksToReach = Math.max(0, d - 3) / speed
    if (!seesUs) ticksToReach += 30 // a wall in the way slows them down a lot
    if (ticksToReach < EAT_TICKS + 6) return { safe: false, why: `${e.type === 'player' ? e.username : e.name} is too close` }
  }
  return { safe: true, why: '' }
}

// danger right on top of us while eating -> stop and fight
function eatingInDanger () {
  const me = bot.entity.position
  return threatsNearby().some(e => e.position.distanceTo(me) < 3.2 && canSee(e))
}

let lastUnsafeLog = 0
function logUnsafe (why) {
  if (Date.now() - lastUnsafeLog < 3000) return
  lastUnsafeLog = Date.now()
  log(`Need to heal but not safe: ${why}`)
}

let unsafeSince = 0
async function eatItem (food, tank) {
  eating = true
  try {
    await holdItem(food)
    bot.activateItem()
    for (let i = 0; i < EAT_TICKS; i++) { // 32 ticks to eat
      await bot.waitForTicks(1)
      if (!tank && i > 2 && eatingInDanger()) { log('Stopped eating - danger!'); break }
    }
    bot.deactivateItem()
  } catch (e) {
    log('Eating failed:', e.message)
  } finally {
    eating = false
  }
}

// ---------------- CRYSTALS ----------------
// ---- target movement prediction ----
const tracks = new Map() // entity id -> { pos, vel }
// measured ONCE per game tick (it used to be measured several times per tick, and the extra
// "didn't move since 0 ms ago" readings dragged the speed toward 0 -> arrows/crystals under-led)
let gameTick = 0
function trackTarget (t) {
  const p = t.position.clone()
  const prev = tracks.get(t.id)
  if (!prev) return tracks.set(t.id, { pos: p, vel: new Vec3(0, 0, 0), tick: gameTick })
  const dt = gameTick - prev.tick
  if (dt <= 0) return
  const v = p.minus(prev.pos).scaled(1 / dt)
  if (v.norm() > 2) v.set(0, 0, 0) // teleport / respawn, ignore
  prev.vel = prev.vel.scaled(0.5).plus(v.scaled(0.5)) // smoothed blocks-per-tick
  prev.pos = p
  prev.tick = gameTick
}
function predictPos (t, ticks = cfg.predictTicks) {
  const tr = tracks.get(t.id)
  if (!tr) return t.position
  const v = tr.vel
  const speed = Math.min(0.6, Math.hypot(v.x, v.z))
  const h = Math.hypot(v.x, v.z) || 1
  return t.position.offset(v.x / h * speed * ticks, 0, v.z / h * speed * ticks)
}

function entityHealth (e) {
  const h = e.metadata && e.metadata[9]
  return typeof h === 'number' && h > 0 && h < 2048 ? h : null
}
const offhandTotem = () => {
  const off = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')]
  return !!off && off.name === 'totem_of_undying'
}

// ---- crystal damage math ----
let bestCrystalDmgSeen = null // best damage the last search could find (used to pick a style)
let crystalFailStreak = 0
let crystalsPlaced = 0

// Would an explosion at `center` actually hurt the owner? (real damage math, not a guess)
// Owner in creative / spectator can't be hurt at all.
function ownerAtRisk (center, power = 6) {
  const owner = ownerEntity()
  if (!owner) return false
  const info = bot.players[owner.username]
  if (info && (info.gamemode === 1 || info.gamemode === 3)) return false
  if (owner.position.distanceTo(center) > power * 2 + 1) return false
  const dmg = crystalDamage(bot, center, owner.position, { armor: entityArmor(owner), difficulty: bot.game.difficulty, power })
  return dmg >= 1
}

// How good is a crystal exploding at `center`? null = not allowed
function crystalScore (center, t, power = 6) {
  if (!isOwner(t) && ownerAtRisk(center, power)) return null // never blow up the owner
  const diff = bot.game.difficulty
  const isPlayer = t.type === 'player'
  const tDmg = crystalDamage(bot, center, predictPos(t), {
    width: t.width || 0.6, height: t.height || 1.8,
    armor: isPlayer ? entityArmor(t) : null,
    difficulty: isPlayer ? diff : 'normal',
    power
  })
  const sDmg = crystalDamage(bot, center, bot.entity.position, { armor: botArmor(bot), difficulty: diff, power })
  if (bestCrystalDmgSeen === null || tDmg > bestCrystalDmgSeen) bestCrystalDmgSeen = tDmg
  // style locked to an explosive = use it even if it's weak (e.g. Easy difficulty)
  const minDmg = ['crystal', 'anchor', 'bed'].includes(settings.style) ? 0.5 : cfg.minCrystalDamage
  if (tDmg < minDmg) return null
  if (sDmg > cfg.maxSelfDamage) return null
  if (sDmg >= bot.health - 1 && !offhandTotem()) return null // would kill us
  if (cfg.selfSafety && sDmg >= bot.health) return null // don't even pop our own totem
  let score = tDmg - sDmg * cfg.selfDamageWeight
  const hp = entityHealth(t)
  if (hp && tDmg >= hp) score += 100 // this one kills (or pops a totem)
  return score
}

// How much damage COULD a crystal / anchor / bed do to this target right now?
// Runs the real explosion math on every usable spot around them (without placing anything).
const potentialCache = new Map() // "kind:targetId" -> { at, dmg }
function boomPotential (t, kind) {
  const key = `${kind}:${t.id}`
  const c = potentialCache.get(key)
  if (c && Date.now() - c.at < 1000) return c.dmg
  const power = kind === 'crystal' ? 6 : 5
  const tp = predictPos(t).floored()
  const isPlayer = t.type === 'player'
  const diff = bot.game.difficulty
  const tArmor = isPlayer ? entityArmor(t) : null
  const myArmor = botArmor(bot)
  const canPlaceObby = has('obsidian')
  let best = 0
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        const pos = tp.offset(dx, dy, dz)
        let center = null
        if (kind === 'crystal') {
          const b = bot.blockAt(pos)
          if (!b || !isAir(pos.offset(0, 1, 0))) continue
          if (b.name === 'obsidian' || b.name === 'bedrock') center = pos.offset(0.5, 1, 0.5) // ready base
          else if (canPlaceObby && isAir(pos) && dy === 0) { // could put obsidian here first
            const below = bot.blockAt(pos.offset(0, -1, 0))
            if (below && below.boundingBox === 'block') center = pos.offset(0.5, 1, 0.5)
          }
        } else if (isAir(pos)) {
          const below = bot.blockAt(pos.offset(0, -1, 0))
          if (below && below.boundingBox === 'block') center = pos.offset(0.5, 0.5, 0.5)
        }
        if (!center || eye().distanceTo(center) > cfg.placeReach + 0.5) continue
        if (entityInBox(center.offset(-0.5, -0.5, -0.5), center.offset(0.5, 0.5, 0.5))) continue
        const tDmg = crystalDamage(bot, center, t.position, {
          width: t.width || 0.6, height: t.height || 1.8, armor: tArmor, difficulty: isPlayer ? diff : null, power
        })
        if (tDmg <= best) continue
        const sDmg = crystalDamage(bot, center, bot.entity.position, { armor: myArmor, difficulty: diff, power })
        if (sDmg > cfg.maxSelfDamage || (sDmg >= bot.health - 1 && !offhandTotem())) continue // unsafe spot
        best = tDmg
      }
    }
  }
  potentialCache.set(key, { at: Date.now(), dmg: best })
  return best
}

// ---- crystal spot search (v2) ----
// Looks at every block within 3 of the target (and within our reach) that could hold a crystal:
// existing obsidian/bedrock, or an air block we can put obsidian into (placed against ANY solid side).
// Every spot is scored with the real explosion math. Also remembers WHY nothing worked, so the bot
// can move to fix it (too far away = walk closer, would hurt us too much = back off).
const FACES = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)]
let crystalNoSpotWhy = '' // '' | 'reach' | 'self' | 'owner' | 'blocks'
let crystalNoSpotAt = 0
let lastBase = null // { pos, at } - re-use the last good base for a fast place/break loop

function obsidianRef (pos) {
  for (const f of FACES) {
    const r = bot.blockAt(pos.plus(f))
    if (r && r.boundingBox === 'block' && r.name !== 'end_crystal') return { ref: r, face: f.scaled(-1) }
  }
  return null
}

function crystalSpots (t) {
  const tp = predictPos(t).floored()
  const myEye = eye()
  const canObby = has('obsidian')
  const spots = []
  const why = { reach: 0, self: 0, owner: 0, ok: 0, blocks: 0 }
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        const pos = tp.offset(dx, dy, dz)
        if (!isAir(pos.offset(0, 1, 0))) continue
        const b = bot.blockAt(pos)
        if (!b) continue
        const ready = b.name === 'obsidian' || b.name === 'bedrock'
        let place = null
        if (!ready) {
          if (!canObby || !replaceable(pos) || dy > 0) continue
          if (entityInBox(pos, pos.offset(1, 1, 1))) continue // can't place a block inside someone
          place = obsidianRef(pos)
          if (!place) continue
        }
        if (entityInBox(pos.offset(0, 1, 0), pos.offset(1, 3, 1))) continue // crystal needs 2 free blocks
        const center = pos.offset(0.5, 1, 0.5)
        if (center.distanceTo(t.position) > 6) continue
        if (myEye.distanceTo(pos.offset(0.5, 0.5, 0.5)) > cfg.placeReach) { why.reach++; continue }
        why.blocks++
        const score = crystalScore(center, t)
        if (score === null) {
          if (!isOwner(t) && ownerAtRisk(center)) why.owner++
          else why.self++
          continue
        }
        why.ok++
        // existing bases are faster (no obsidian to place first)
        spots.push({ pos, place, score: score + (ready ? 1.5 : 0) })
      }
    }
  }
  spots.sort((a, b) => b.score - a.score)
  if (!spots.length) {
    crystalNoSpotAt = Date.now()
    crystalNoSpotWhy = why.self ? 'self' : why.owner ? 'owner' : why.reach ? 'reach' : 'blocks'
  } else crystalNoSpotWhy = ''
  return spots
}

function crystalSpotOk (basePos, target) {
  return crystalScore(basePos.offset(0.5, 1, 0.5), target)
}

async function crystalCombo (t) {
  lastCrystalPlace = Date.now()
  bestCrystalDmgSeen = null
  let base = null
  // fast loop: same base as last time, still good? skip the search
  if (lastBase && Date.now() - lastBase.at < 1500) {
    const b = bot.blockAt(lastBase.pos)
    if (b && (b.name === 'obsidian' || b.name === 'bedrock') && isAir(lastBase.pos.offset(0, 1, 0)) &&
        eye().distanceTo(lastBase.pos.offset(0.5, 0.5, 0.5)) <= cfg.placeReach &&
        !entityInBox(lastBase.pos.offset(0, 1, 0), lastBase.pos.offset(1, 3, 1)) && crystalSpotOk(lastBase.pos, t) !== null) base = b
  }
  if (!base) {
    const spots = crystalSpots(t)
    const best = spots[0]
    if (best && best.place) {
      await holdItem(items().find(i => i.name === 'obsidian'))
      // placeBlock waits for the server; don't let a slow server freeze the fight
      await Promise.race([bot.placeBlock(best.place.ref, best.place.face).catch(() => {}), sleep(300)])
      const placed = bot.blockAt(best.pos)
      if (placed && placed.name === 'obsidian') base = placed
    } else if (best) base = bot.blockAt(best.pos)
  }
  if (!base) {
    crystalFailStreak++
    if (crystalFailStreak % 10 === 1) {
      const why = { self: 'would hurt me too much - backing off', owner: `${cfg.owner} is in the blast`, reach: 'out of reach - moving closer', blocks: 'no blocks to put it on' }[crystalNoSpotWhy] || crystalNoSpotWhy
      log(`No crystal spot (${why}; best damage seen: ${bestCrystalDmgSeen === null ? '-' : bestCrystalDmgSeen.toFixed(1)}, obsidian: ${countOf('obsidian')})`)
    }
    return
  }
  crystalFailStreak = 0
  lastBase = { pos: base.position.clone(), at: Date.now() }
  const crystal = items().find(i => i.name === 'end_crystal')
  if (!crystal) return
  await holdItem(crystal)
  await bot.activateBlock(base, new Vec3(0, 1, 0))
  crystalsPlaced++
  if (crystalsPlaced % 10 === 1) log(`Crystal placed (#${crystalsPlaced}) at ${base.position}`)
  // the crystal gets hit the instant it spawns (see entitySpawn below)
}

// crystal we hit is gone -> place the next one right away (place / break / place loop)
bot.on('entityGone', (e) => {
  if (!isCrystal(e) || mode !== 'fight') return
  if (Date.now() - lastCrystalHit < 600) lastCrystalPlace = 0
})

function tryBreakCrystal (crystal, t) {
  const me = bot.entity.position
  if (crystal.position.distanceTo(me) > cfg.attackReach) return false
  if (crystal.position.distanceTo(t.position) > 6) return false
  // same damage math: only blow it up if it hurts them and is safe for us
  if (crystalScore(crystal.position, t) === null) return false
  bot.attack(crystal)
  lastCrystalHit = Date.now()
  return true
}

function breakCrystalsNear (t, now) {
  if (now - lastCrystalHit < cfg.crystalBreakDelayMs) return
  for (const e of Object.values(bot.entities)) {
    if (isCrystal(e) && tryBreakCrystal(e, t)) return
  }
}

bot.on('entitySpawn', (e) => {
  if (mode !== 'fight' || !isCrystal(e)) return
  const t = getTarget()
  if (t) tryBreakCrystal(e, t)
})

function crystalReady (t, dist, now) {
  if (!cfg.useCrystals || dist > 6) return false
  if (t.type !== 'player' && !isBigMob(t)) return false // don't waste crystals on zombies
  if (now - lastCrystalPlace < cfg.crystalDelayMs) return false
  if (!has('end_crystal')) return false
  return true // the damage math decides if a spot is safe
}

// ---------------- MELEE ----------------
function pickWeapon (t) {
  const theirOffhand = t.equipment && t.equipment[1]
  if (theirOffhand && theirOffhand.name === 'shield') {
    const axe = findItem(AXES) // axes disable shields
    if (axe) return axe
  }
  return findItem(SWORDS) || findItem(AXES)
}

function weaponCooldown () {
  const n = bot.heldItem ? bot.heldItem.name : ''
  if (n === 'mace') return 1700 // mace swings slowly (0.6 attack speed)
  if (n === 'trident') return 950
  if (n.endsWith('_spear')) return 900
  if (n.endsWith('_sword')) return 650
  if (n.startsWith('netherite_axe') || n.startsWith('diamond_axe')) return 1050
  if (n.endsWith('_axe')) return 1250
  return 300
}

let critJumpAt = 0
function melee (t, now, forcedWeapon) {
  const weapon = forcedWeapon || pickWeapon(t)
  if (weapon && (!bot.heldItem || bot.heldItem.name !== weapon.name)) {
    busy = true
    holdItem(weapon).catch(() => {}).finally(() => { busy = false })
    return
  }
  const inLiquid = bot.entity.isInWater || bot.entity.isInLava
  // crit jump, but only if the last crit attempt didn't fail (landed without hitting)
  const sinceJump = now - critJumpAt
  const critFailed = bot.entity.onGround && sinceJump > 150 && sinceJump < 1000 // landed again, no hit
  if (cfg.crits && !inLiquid && !critFailed && !frustrated(now)) {
    if (bot.entity.onGround) {
      // jump, stop sprinting (sprinting cancels crits), hit on the way down
      critJumpAt = now
      noSprintUntil = now + 450
      bot.setControlState('jump', true)
      setTimeout(() => bot.setControlState('jump', false), 80)
      return
    }
    if (bot.entity.velocity.y > -0.05) return // still going up
  }
  bot.attack(t)
  critJumpAt = 0
  lastAttack = now
  noSprintUntil = Math.max(noSprintUntil, now + 120) // W-tap for extra knockback
}

// ---------------- MACE PvP ----------------
// 1. look straight down, jump, throw a wind charge at its own feet -> launched up
// 2. switch to the mace and steer toward the target in the air
// 3. hit while falling: the mace does extra damage for every block fallen
//    (with Wind Burst it gets launched again -> chain smashes)
function maceReady (t, dist, now) {
  if (!cfg.useMace || maceActive || now - lastMace < cfg.maceCooldownMs) return false
  if (dist > 4 || !bot.entity.onGround || bot.entity.isInWater || bot.entity.isInLava) return false
  if (!has('mace') || !has('wind_charge')) return false
  // needs open sky above to fly up
  const p = bot.entity.position.floored()
  // and solid ground right under it AND around it - on a bridge / cliff edge the charge falls past
  // the edge and never explodes next to us
  const solid = (pos) => { const b = bot.blockAt(pos); return !!b && b.boundingBox === 'block' }
  if (!solid(p.offset(0, -1, 0))) return false
  const fp = bot.entity.position
  for (const [ox, oz] of [[0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]]) {
    if (!solid(new Vec3(fp.x + ox, fp.y - 1, fp.z + oz).floored())) return false
  }
  for (let y = 2; y <= 6; y++) if (!isAir(p.offset(0, y, 0))) return false
  return true
}

let lastKnockback = null // did the server push us up? (for the log)
let windThrownAt = 0
// The push from our OWN wind charge sometimes arrives broken (through the 26.3 -> 26.1 bridge):
// the bot only "jumps". If a wind charge goes off right under us and the push is too weak,
// work out the real push with Minecraft's wind charge formula and apply it ourselves.
bot._client.on('explosion', (p) => {
  if (!maceActive) return
  lastKnockback = p.playerKnockback || null
  const kb = p.playerKnockback
  const c = p.center
  if (!c || Date.now() - windThrownAt > 1500) return
  const center = new Vec3(c.x, c.y, c.z)
  const feet = bot.entity.position
  const radius = p.radius || 1.2
  const dist = feet.distanceTo(center) / (radius * 2)
  if (dist >= 1) return // too far away to be pushed
  const eyeP = feet.offset(0, 1.62, 0)
  const dir = eyeP.minus(center)
  const len = dir.norm() || 1
  const impact = (1 - dist) * 1.22 // wind charges push players 1.22x
  const want = new Vec3(dir.x / len * impact, dir.y / len * impact, dir.z / len * impact)
  const got = kb ? kb.y : 0
  log(`Wind push from server: ${kb ? `x${kb.x.toFixed(2)} y${kb.y.toFixed(2)} z${kb.z.toFixed(2)}` : 'none'} | expected y${want.y.toFixed(2)}`)
  if (got < want.y * 0.5) {
    // server's push was too weak / missing -> replace it with the real one
    if (kb) { bot.entity.velocity.x -= kb.x; bot.entity.velocity.y -= kb.y; bot.entity.velocity.z -= kb.z }
    bot.entity.velocity.x += want.x
    bot.entity.velocity.y += want.y
    bot.entity.velocity.z += want.z
    log('Fixed the wind push myself')
  }
})

// one wind charge launch; returns how high we got
async function windLaunch () {
  const wc = items().find(i => i.name === 'wind_charge')
  if (!wc) return { ok: false, why: 'no wind charges' }
  await holdItem(wc)
  await bot.waitForTicks(1) // give the item swap time to reach the server
  if (!bot.heldItem || bot.heldItem.name !== 'wind_charge') return { ok: false, why: 'wind charge not in hand' }
  await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down
  await bot.waitForTicks(1) // make sure the server knows we're looking down
  lastKnockback = null
  const y0 = bot.entity.position.y
  bot.setControlState('jump', true)
  await bot.waitForTicks(1)
  bot.setControlState('jump', false)
  windThrownAt = Date.now()
  const before = countOf('wind_charge')
  const onGroundAtThrow = bot.entity.onGround
  bot.activateItem() // wind charge at our feet
  let rise = 0
  for (let i = 0; i < 8; i++) { // a normal jump only goes ~1.25 up; a launch goes way higher
    await bot.waitForTicks(1)
    rise = Math.max(rise, bot.entity.position.y - y0)
    if (rise > 2) return { ok: true, rise }
  }
  const after = countOf('wind_charge')
  const thrown = after < before ? 'charge was thrown' : 'charge NOT thrown'
  const extra = `${thrown}, ${before}->${after} left, ${onGroundAtThrow ? 'was on ground' : 'already in air'}`
  return { ok: false, rise, why: (lastKnockback ? 'pushed but not up' : 'no explosion seen') + ` (${extra})` }
}

async function maceCombo () {
  maceActive = true
  lastMace = Date.now()
  try {
    bot.clearControlStates()
    let r = await windLaunch()
    if (!r.ok && r.why !== 'no wind charges') {
      // step back from the target a bit (the charge may have hit them instead of the ground)
      bot.setControlState('back', true)
      await bot.waitForTicks(4)
      bot.setControlState('back', false)
      log(`Mace launch failed (${r.why}${r.rise !== undefined ? ', rose ' + r.rise.toFixed(1) : ''}) - retrying`)
      for (let i = 0; i < 20 && !bot.entity.onGround; i++) await bot.waitForTicks(1) // land first
      await bot.waitForTicks(10) // wind charge cooldown is half a second
      r = await windLaunch()
    }
    if (!r.ok) { log(`Mace launch failed again (${r.why})`); return }
    await holdItem(findItem(['mace']))
    await smashLoop(5000, false)
  } catch (e) {
    log('Mace error:', e.message)
  } finally {
    bot.clearControlStates()
    maceActive = false
  }
}

// Fall toward the target and hit with the mace on the way down (chains with Wind Burst).
// stepOff = walk off a pillar first
async function smashLoop (maxMs, stepOff) {
  {
    let peakY = bot.entity.position.y
    let hits = 0
    const start = Date.now()
    while (Date.now() - start < maxMs) {
      await bot.waitForTicks(1)
      const t = getTarget()
      if (!t) break
      const p = bot.entity.position
      peakY = Math.max(peakY, p.y)
      trackTarget(t)
      const aim = predictPos(t, 4) // steer to where they're running, not where they are
      bot.lookAt(aim.offset(0, (t.height || 1.8) * 0.5, 0), true).catch(() => {})
      const horiz = Math.hypot(aim.x - p.x, aim.z - p.z)
      bot.setControlState('forward', horiz > 0.7 || stepOff)
      const fall = peakY - p.y
      // landed (when stepping off a pillar: only after actually dropping)
      if (bot.entity.onGround && Date.now() - start > 400 && (!stepOff || fall > 1)) break
      if (stepOff && Date.now() - start > 2500 && fall < 1) break // couldn't get off the pillar
      const reach = eye().distanceTo(t.position.offset(0, (t.height || 1.8) / 2, 0))
      if (bot.entity.velocity.y < 0 && fall >= 1.5 && reach <= 3.6) {
        bot.attack(t)
        lastAttack = Date.now()
        hits++
        log(`MACE SMASH #${hits} from ${fall.toFixed(1)} blocks`)
        if (hits === 1 && t.type === 'player') say('BONK.')
        peakY = p.y // Wind Burst may launch us again for another smash
      }
    }
    if (!hits) log('Mace launch missed')
    return hits
  }
}

// ---------------- MORE PvP STYLES ----------------
const SPEARS = ['netherite_spear', 'diamond_spear', 'iron_spear', 'copper_spear', 'golden_spear', 'stone_spear', 'wooden_spear']
const RANGED = { // projectile speed (blocks/tick) and how long to charge
  bow: { speed: 3.0, chargeTicks: 21 },
  crossbow: { speed: 3.15, chargeTicks: 26 },
  trident: { speed: 2.5, chargeTicks: 12 }
}
let comboActive = false // ranged / bomb / spear combos drive the bot themselves
let lastRanged = 0
let lastBomb = 0
let lastPot = 0
let lastWeb = 0
let lastLava = 0
let lastSpear = 0
let shotsFired = 0

const dimension = () => String(bot.game.dimension || '')
const inNether = () => dimension().includes('nether')
const arrows = () => findItem(['arrow', 'spectral_arrow', 'tipped_arrow'])
const enchLvl = (it, name) => {
  try { const e = enchantList(it).find(x => x.name === name); return e ? e.lvl : 0 } catch (e) { return 0 }
}
const throwableTrident = () => items().find(i => i.name === 'trident' && !enchLvl(i, 'riptide'))
const anyBed = () => items().find(i => i.name.endsWith('_bed'))
const targetHasShield = (t) => { const o = t.equipment && t.equipment[1]; return !!o && o.name === 'shield' }

// weapon each style hits with (null = normal best sword/axe)
function styleWeapon (style, locked) {
  if (style === 'axe') return findItem(AXES)
  if (style === 'spear') return findItem(SPEARS)
  if (style === 'trident') return findItem(['trident'])
  if (style === 'mace' && locked) return findItem(['mace'])
  return null
}

// --- pots: throw a splash healing potion at its own feet (all styles) ---
function maybeSplashHeal (now, at) {
  if (at === undefined) at = currentStyle === 'pot' ? 14 : 8
  if (bot.health > at || now - lastPot < 1200 || busy || eating) return false
  const pot = items().find(i => i.name === 'splash_potion')
  if (!pot) return false
  lastPot = now
  busy = true
  ;(async () => {
    try {
      await holdItem(pot)
      await bot.look(bot.entity.yaw, -Math.PI / 2, true) // straight down
      bot.activateItem()
      log(`Splash heal (HP ${Math.round(bot.health)})`)
    } catch (e) {} finally { busy = false }
  })()
  return true
}

// --- bow / crossbow / trident: real projectile aim with gravity + target leading ---
function rangedReady (style, now) {
  if (comboActive || now - lastRanged < 250) return false
  if (style === 'bow') return has('bow') && !!arrows()
  if (style === 'crossbow') return has('crossbow') && !!arrows()
  if (style === 'trident') return !!throwableTrident()
  return false
}

// ticksLeft: ticks until the shot fires. Strafe while drawing, but stand still for the last few
// ticks - projectiles inherit our movement, so moving at release pushes the shot sideways.
async function aimAtTarget (style, ticksLeft = 99) {
  const t = getTarget()
  if (!t) return false
  trackTarget(t)
  const tr = tracks.get(t.id)
  const vel = tr ? tr.vel : new Vec3(0, 0, 0)
  const h = t.height || 1.8
  // aim at the chest; a target in the air is aimed lower (it's coming down)
  const aimPoint = t.position.offset(0, t.onGround === false ? h * 0.4 : h * 0.55, 0)
  const myVel = bot.entity.velocity
  const a = aimProjectile(eye().offset(0, -0.1, 0), aimPoint, vel, {
    speed: RANGED[style].speed,
    shooterVel: ticksLeft <= 3 ? myVel : null,
    inAir: t.onGround === false
  })
  if (a) await bot.look(a.yaw, a.pitch, true)
  const strafe = cfg.strafe && ticksLeft > 4
  bot.setControlState('left', strafe && strafeDir < 0)
  bot.setControlState('right', strafe && strafeDir > 0)
  return true
}

async function rangedCombo (style) {
  comboActive = true
  lastRanged = Date.now()
  try {
    const weapon = style === 'trident' ? throwableTrident() : findItem([style])
    if (!weapon) return
    bot.clearControlStates()
    await holdItem(weapon)
    let charge = RANGED[style].chargeTicks
    if (style === 'crossbow') charge -= 5 * enchLvl(weapon, 'quick_charge')
    bot.activateItem() // draw the bow / load the crossbow / raise the trident
    for (let i = 0; i < charge; i++) {
      await bot.waitForTicks(1)
      if (!(await aimAtTarget(style, style === 'crossbow' ? 99 : charge - i))) { bot.deactivateItem(); return }
    }
    // don't waste the shot on a wall: wait (still drawn) until we can see them
    for (let i = 0; i < 20 && style !== 'crossbow'; i++) {
      const t = getTarget()
      if (!t) break
      if (canSee(t)) break
      await bot.waitForTicks(1)
      await aimAtTarget(style, 0)
    }
    await aimAtTarget(style, 0) // final aim with zero movement
    bot.deactivateItem() // bow + trident fire here; crossbow is now loaded
    if (style === 'crossbow') {
      bot.clearControlStates()
      await bot.waitForTicks(3)
      if (!(await aimAtTarget(style, 0))) return
      bot.activateItem() // shoot the loaded crossbow
      await bot.waitForTicks(1)
      bot.deactivateItem()
    }
    shotsFired++
    if (shotsFired % 5 === 1) log(`${style} shot #${shotsFired} at ${targetName}`)
  } catch (e) {
    log('Ranged error:', e.message)
  } finally {
    bot.clearControlStates()
    comboActive = false
  }
}

// --- spear: sprint at the target holding the spear out (charge attack) ---
function spearChargeReady (dist, now) {
  return !comboActive && dist > 3 && dist < 9 && now - lastSpear > 3000 && !!findItem(SPEARS) && bot.entity.onGround
}

async function spearCharge () {
  comboActive = true
  lastSpear = Date.now()
  try {
    await holdItem(findItem(SPEARS))
    bot.activateItem() // hold the spear out
    for (let i = 0; i < 30; i++) {
      await bot.waitForTicks(1)
      const t = getTarget()
      if (!t) break
      bot.lookAt(predictPos(t, 2).offset(0, (t.height || 1.8) * 0.6, 0), true).catch(() => {})
      bot.setControlState('forward', true)
      bot.setControlState('sprint', true)
      if (bot.entity.position.distanceTo(t.position) < 1.5) break
    }
    bot.deactivateItem()
    log('Spear charge')
  } catch (e) {
    log('Spear error:', e.message)
  } finally {
    bot.clearControlStates()
    comboActive = false
  }
}

// --- respawn anchor / bed bombs ---
function bombReady (kind, dist, now) {
  if (comboActive || busy || now - lastBomb < 450 || dist > 6) return false
  return kind === 'anchor' ? (has('respawn_anchor') && has('glowstone')) : !!anyBed()
}

// best air spot next to the target to put the bomb (scored with real explosion math, power 5)
function findBombSpot (t, kind) {
  const tp = predictPos(t).floored()
  const me = bot.entity.position
  let best = null
  let bestScore = -Infinity
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = 0; dy <= 1; dy++) {
        const pos = tp.offset(dx, dy, dz)
        if (!isAir(pos)) continue
        const below = bot.blockAt(pos.offset(0, -1, 0))
        if (!below || below.boundingBox !== 'block') continue
        if (eye().distanceTo(pos.offset(0.5, 0.5, 0.5)) > cfg.placeReach) continue
        if (entityInBox(pos, pos.offset(1, 1, 1))) continue
        let center = pos.offset(0.5, 0.5, 0.5)
        if (kind === 'bed') {
          // the bed's head goes one block further in the direction the bot is facing
          const fx = pos.x + 0.5 - me.x
          const fz = pos.z + 0.5 - me.z
          const step = Math.abs(fx) > Math.abs(fz) ? new Vec3(Math.sign(fx), 0, 0) : new Vec3(0, 0, Math.sign(fz))
          const head = pos.plus(step)
          const headBelow = bot.blockAt(head.offset(0, -1, 0))
          if (!isAir(head) || !headBelow || headBelow.boundingBox !== 'block' || entityInBox(head, head.offset(1, 1, 1))) continue
          center = head.offset(0.5, 0.5, 0.5)
        }
        const score = crystalScore(center, t, 5)
        if (score !== null && score > bestScore) { best = { pos, below }; bestScore = score }
      }
    }
  }
  return best
}

async function bombCombo (kind, t) {
  comboActive = true
  lastBomb = Date.now()
  try {
    const spot = findBombSpot(t, kind)
    if (!spot) return
    bot.clearControlStates()
    await holdItem(kind === 'anchor' ? items().find(i => i.name === 'respawn_anchor') : anyBed())
    await Promise.race([bot.placeBlock(spot.below, new Vec3(0, 1, 0)).catch(() => {}), sleep(350)])
    const block = bot.blockAt(spot.pos)
    if (!block || (kind === 'anchor' ? block.name !== 'respawn_anchor' : !block.name.endsWith('_bed'))) return
    if (kind === 'anchor') {
      await holdItem(items().find(i => i.name === 'glowstone'))
      await bot.activateBlock(block) // charge it
      await bot.waitForTicks(1)
      // blow it up with anything that ISN'T glowstone
      await holdItem(findItem(SWORDS) || findItem(AXES) || findItem(['mace']) || findItem(SPEARS))
      await bot.activateBlock(bot.blockAt(spot.pos))
    } else {
      await bot.activateBlock(block) // beds explode in the Nether / End
    }
    log(`${kind} bomb at ${spot.pos}`)
  } catch (e) {
    log(`${kind} error:`, e.message)
  } finally {
    comboActive = false
  }
}

// --- UHC tricks: cobweb the target, drop lava on them (and pick it back up) ---
function uhcTricks (t, dist, now) {
  if (dist > 4.5 || !t.onGround) return false
  const feet = t.position.floored()
  const below = bot.blockAt(feet.offset(0, -1, 0))
  if (!below || below.boundingBox !== 'block' || !isAir(feet)) return false
  const owner = ownerEntity()
  const ownerNear = owner && !isOwner(t) && owner.position.distanceTo(t.position) < 8

  if (has('cobweb') && now - lastWeb > 6000) {
    lastWeb = now
    busy = true
    ;(async () => {
      try {
        await holdItem(items().find(i => i.name === 'cobweb'))
        await Promise.race([bot.placeBlock(below, new Vec3(0, 1, 0)).catch(() => {}), sleep(300)])
        log('Cobweb trap on', targetName)
      } catch (e) {} finally { busy = false }
    })()
    return true
  }
  if (has('lava_bucket') && !ownerNear && !mobInfo(t).fireProof && now - lastLava > 10000) {
    lastLava = now
    busy = true
    ;(async () => {
      try {
        await holdItem(items().find(i => i.name === 'lava_bucket'))
        await bot.lookAt(below.position.offset(0.5, 1, 0.5), true)
        bot.activateItem()
        log('Lava on', targetName)
        // scoop the lava back up after a few seconds so it doesn't burn the world
        setTimeout(async () => {
          try {
            const lava = bot.blockAt(feet)
            const bucket = items().find(i => i.name === 'bucket')
            if (!lava || lava.name !== 'lava' || !bucket || comboActive) return
            await holdItem(bucket)
            await bot.lookAt(feet.offset(0.5, 0.2, 0.5), true)
            bot.activateItem()
          } catch (e) {}
        }, 3000)
      } catch (e) {} finally { busy = false }
    })()
    return true
  }
  return false
}

// ---------------- STYLE BRAIN ----------------
// Picks crystal / mace / sword. You can force one with !style, otherwise it decides itself.
let currentStyle = 'sword'
let lastStyleThink = 0
let lastStyleTarget = null

function openSky () {
  const p = bot.entity.position.floored()
  for (let y = 2; y <= 6; y++) if (!isAir(p.offset(0, y, 0))) return false
  return true
}

// ---------------- MOB KNOWLEDGE ----------------
// What actually works (and what doesn't) against each mob, from how Minecraft works:
//   noArrows   - arrows / tridents can't hurt it (teleports away or deflects them)
//   fireProof  - lava / fire does nothing
//   noBoom     - explosions don't work on it (or heal / are pointless)
//   noMelee    - hitting it up close hurts US (thorns spikes) or is suicide -> stay at range
//   ranged     - flies or sits out of reach -> shoot it
//   kite       - hits extremely hard up close -> keep distance
//   noWind     - wind charges don't push it / bounce back
//   tip        - shown in the log / !why
const MOB_INFO = {
  enderman: { noArrows: true, tip: 'endermen teleport away from arrows and tridents - melee only' },
  breeze: { noArrows: true, noWind: true, tip: 'breezes deflect arrows and tridents - melee or mace' },
  blaze: { fireProof: true, ranged: true, tip: 'fire-proof, flies - shoot it' },
  ghast: { fireProof: true, ranged: true, tip: 'flies high - bow or trident' },
  magma_cube: { fireProof: true, tip: 'fire-proof' },
  wither_skeleton: { fireProof: true, tip: 'fire-proof, gives wither - hit and back off' },
  wither: { fireProof: true, kite: true, tip: 'arrows stop working at half health (wither armor)' },
  zombified_piglin: { fireProof: true },
  strider: { fireProof: true },
  warden: { kite: true, tip: 'hits for half your health - stay out of reach, crystals / anchors / bow' },
  ravager: { kite: true },
  iron_golem: { kite: true },
  guardian: { noMelee: true, ranged: true, tip: 'spikes hurt you when you hit it - shoot it' },
  elder_guardian: { noMelee: true, ranged: true, tip: 'spikes hurt you when you hit it - shoot it' },
  creeper: { kite: true, ranged: true, tip: 'explodes - shoot it or hit and back off' },
  shulker: { ranged: true, tip: 'armored when closed - shoot it when it opens' },
  ender_dragon: { ranged: true, noBoom: true, tip: 'shoot it / hit its head when it perches' },
  phantom: { ranged: true }, vex: { ranged: false }, bat: { ranged: true },
  slime: { noBoom: true }, silverfish: { noBoom: true }, endermite: { noBoom: true }
}
const mobInfo = (t) => (t && t.type !== 'player' && MOB_INFO[t.name]) || {}
const PROJECTILE_STYLES = new Set(['bow', 'crossbow', 'trident'])
// would this style do NOTHING to this mob?
function useless (style, t) {
  const m = mobInfo(t)
  if (m.noArrows && PROJECTILE_STYLES.has(style)) return true
  if (t.name === 'wither' && PROJECTILE_STYLES.has(style) && (entityHealth(t) || 300) <= 150) return true // wither armor
  if (m.noBoom && BOOM_SET.includes(style)) return true
  return false
}
const projectilesWork = (t) => !useless('bow', t)

function canUseStyle (style, t) {
  if (useless(style, t)) return false
  if (cfg.styles && !cfg.styles.includes(style)) return false
  // explosives: players and BIG mobs (warden, wither...), never if it would hurt the owner (unless the owner IS the target)
  const explosiveOk = (t.type === 'player' || isBigMob(t)) && !(!isOwner(t) && ownerAtRisk(t.position.offset(0, 0.5, 0), 6))
  switch (style) {
    case 'crystal': return cfg.useCrystals && explosiveOk && has('end_crystal')
    case 'anchor': return explosiveOk && !inNether() && has('respawn_anchor') && has('glowstone') // anchors only explode outside the Nether
    case 'bed': return explosiveOk && !dimension().includes('overworld') && !!anyBed() // beds only explode in Nether / End
    case 'mace': return cfg.useMace && has('mace') && has('wind_charge')
    case 'bow': return has('bow') && !!arrows()
    case 'crossbow': return has('crossbow') && !!arrows()
    case 'trident': return !!throwableTrident()
    case 'axe': return !!findItem(AXES)
    case 'spear': return !!findItem(SPEARS)
    case 'uhc': return (has('cobweb') || has('lava_bucket') || has('bow')) && !!(findItem(SWORDS) || findItem(AXES))
    case 'pot': return has('splash_potion') && !!(findItem(SWORDS) || findItem(AXES))
    default: return true // sword always works (even with fists)
  }
}

// AUTO: score every style for this fight and take the best one
// ---------------- FIGHT LEARNING ----------------
// Measures how well each style is ACTUALLY doing in this fight (damage per second),
// and remembers it per opponent type (saved in settings.json) for next time.
let fightStats = new Map() // style -> { time, hits, dmg }
let statsTarget = null
let statsKey = null // opponent type of the current fight ('player', 'zombie', ...)
let lastStatTick = 0
let lastTargetHp = null
let styleSince = 0
const opponentKey = (t) => t.type === 'player' ? 'player' : t.name

function statFor (s) {
  if (!fightStats.has(s)) fightStats.set(s, { time: 0, hits: 0, dmg: 0 })
  return fightStats.get(s)
}

function trackFight (t, now) {
  if (statsTarget !== t.id) {
    saveLearning()
    fightStats = new Map()
    statsTarget = t.id
    statsKey = opponentKey(t)
    lastTargetHp = null
    lastStatTick = now
    styleSince = now
  }
  const st = statFor(currentStyle)
  st.time += Math.min(0.5, (now - lastStatTick) / 1000)
  lastStatTick = now
  const hp = entityHealth(t)
  if (hp !== null) {
    if (lastTargetHp !== null && hp < lastTargetHp) st.dmg += lastTargetHp - hp
    lastTargetHp = hp
  }
}
// a hit on the target counts for the style in use; a popped totem counts a lot
bot.on('entityHurt', (e) => { if (statsTarget === e.id) statFor(currentStyle).hits++ })
bot._client.on('entity_status', (p) => {
  if (p.entityStatus === 35 && statsTarget === p.entityId) {
    statFor(currentStyle).dmg += 20
    // they just popped: they're at 1 heart with no totem in hand for a moment -> crystal them NOW
    lastCrystalPlace = 0
    lastBomb = 0
    log(`${targetName} popped a totem - pressing`)
  }
})

// damage per second this fight (health drop if we can see it, otherwise ~3 per hit)
function styleDps (s) {
  const st = fightStats.get(s)
  if (!st || st.time < 3) return null // not enough data yet
  return (st.dmg > 0 ? st.dmg : st.hits * 3) / st.time
}

function saveLearning () {
  const key = statsKey
  if (!fightStats.size || !key) return
  settings.learn = settings.learn || {}
  const mem = settings.learn[key] = settings.learn[key] || {}
  for (const [s, st] of fightStats) {
    if (st.time < 3) continue
    const dps = (st.dmg > 0 ? st.dmg : st.hits * 3) / st.time
    const old = mem[s]
    mem[s] = old ? { dps: old.dps * 0.7 + dps * 0.3, n: old.n + 1 } : { dps, n: 1 } // slow-moving average
  }
  saveSettings()
}

const FLYING = new Set(['phantom', 'ghast', 'blaze', 'bat', 'vex', 'happy_ghast', 'breeze'])
const MELEE_SET = ['sword', 'axe', 'spear', 'uhc', 'pot']
const RANGED_SET = ['bow', 'crossbow', 'trident']
const BOOM_SET = ['crystal', 'anchor', 'bed']

// AUTO: score every style for THIS fight (situation + what's working + memory)
function autoPick (t) {
  const now = Date.now()
  const dist = bot.entity.position.distanceTo(t.position)
  const ok = (s) => canUseStyle(s, t)
  const weakBoom = (bestCrystalDmgSeen !== null && bestCrystalDmgSeen < 6) || crystalFailStreak >= 3
  const scores = {
    crystal: ok('crystal') ? 10 : -1,
    anchor: ok('anchor') ? 12 : -1, // favourite: anchors hit hardest and don't need obsidian
    bed: ok('bed') ? 9 : -1,
    mace: ok('mace') && openSky() ? 8 : -1,
    bow: ok('bow') ? 1 : -1,
    crossbow: ok('crossbow') ? 0.9 : -1,
    trident: ok('trident') ? 2 : -1,
    axe: ok('axe') ? 3 : -1,
    pot: ok('pot') ? 3 : -1,
    sword: findItem(SWORDS) ? 5 : 2,
    uhc: ok('uhc') ? 4.8 : -1,
    spear: ok('spear') ? 4.5 : -1
  }
  const why = {}
  const add = (list, v, reason) => {
    for (const s of [].concat(list)) if (scores[s] >= 0) { scores[s] += v; if (v > 0) why[s] = reason }
  }

  // --- explosives: how much would they ACTUALLY do right now? (real explosion math) ---
  for (const kind of BOOM_SET) {
    if (scores[kind] < 0) continue
    const pot = boomPotential(t, kind)
    if (pot <= 0.5) { scores[kind] = -1; continue } // no usable spot
    const bonus = Math.max(-7, Math.min(6, (pot - 8) / 3))
    scores[kind] += bonus
    if (bonus > 1) why[kind] = `${kind} would do ~${Math.round(pot)} damage`
  }
  if (weakBoom) add(BOOM_SET, -3, 'explosions weak')
  add('anchor', 0.01, 'anchor PvP - the best style')
  if (weakBoom) add('mace', 1.5, 'explosions weak')
  // --- RANGE: every weapon has distances where it's best, and stops working past some point ---
  //               [best from, best to, useless past]
  const RANGE_FIT = {
    sword: [0, 3.5, 7], axe: [0, 3.5, 7], pot: [0, 3.5, 7], uhc: [0, 4, 12], spear: [0, 6, 10],
    mace: [0, 4, 7], crystal: [0, 5, 8], anchor: [0, 5, 8], bed: [0, 5, 8],
    trident: [5, 24, 40], crossbow: [6, 32, 55], bow: [9, 45, 70]
  }
  for (const [s, [a, b, max]] of Object.entries(RANGE_FIT)) {
    if (scores[s] < 0) continue
    let fit
    if (dist >= a && dist <= b) fit = 2
    else if (dist < a) fit = 2 - (a - dist) * 0.7 // too close for this ranged weapon
    else fit = 2 - ((dist - b) / Math.max(1, max - b)) * 6 // too far
    fit = Math.max(-8, fit)
    scores[s] += fit
    if (fit >= 2 && dist > 7 && !why[s]) why[s] = `best weapon at ${Math.round(dist)} blocks`
  }
  // running away / up high / hard to walk to -> shoot
  const trk = tracks.get(t.id)
  if (trk) {
    const away = new Vec3(t.position.x - bot.entity.position.x, 0, t.position.z - bot.entity.position.z)
    const len = away.norm() || 1
    const runSpeed = (trk.vel.x * away.x + trk.vel.z * away.z) / len // + = moving away from us
    if (runSpeed > 0.15 && dist > 6) add(RANGED_SET, 2.5, 'target running away')
  }
  const up = t.position.y - bot.entity.position.y
  if (up > 3 && dist > 4) add(RANGED_SET, 3, 'target up high')
  const held = t.equipment && t.equipment[0] ? t.equipment[0].name : ''
  if (targetHasShield(t)) add('axe', 4, 'target has a shield')
  if (held === 'bow' || held === 'crossbow') { add(['mace', ...MELEE_SET], 1.5, 'target is an archer - rush them'); add(RANGED_SET, -2) }
  if (t.type === 'player') {
    const armor = entityArmor(t)
    if (armor.armor < 10) add(['crystal', 'anchor', 'bed', 'sword'], 2, 'target has weak armor')
    if (armor.epf >= 16) add(BOOM_SET, -2)
  }
  const hp = entityHealth(t)
  if (hp !== null && hp <= 6) add(['sword', 'axe', 'crystal'], 2, 'target almost dead - finish them')
  if (bot.health <= 8 && totemsLeft() === 0) { add(RANGED_SET, 3, 'low health - keep distance'); add('pot', 4, 'low health - heal with pots') }
  else if (bot.health < 12) add('pot', 3, 'hurt - fight with pots')
  if (FLYING.has(t.name)) { add(RANGED_SET, 6, 'flying mob'); add(MELEE_SET, -2) }
  if (t.name === 'creeper') { add(RANGED_SET, 5, 'creeper - shoot it from far'); add(MELEE_SET, -1) }
  // mob knowledge
  const mi = mobInfo(t)
  if (mi.noMelee) { add(RANGED_SET, 6, mi.tip); add([...MELEE_SET, 'mace', 'sword'], -4) }
  if (mi.kite) { add([...RANGED_SET, ...BOOM_SET], 2.5, mi.tip || 'hits hard - keep distance'); add(MELEE_SET, -1.5) }
  if (mi.ranged && !FLYING.has(t.name)) add(RANGED_SET, 3, mi.tip || 'hard to reach')
  if (mi.noArrows) add(['sword', 'axe', 'mace'], 1, mi.tip)
  if (mi.fireProof) add('uhc', -3)
  const feetBlock = bot.blockAt(t.position.floored())
  if (feetBlock && feetBlock.name === 'water') add('trident', 4, 'target in water')

  // --- what's working in THIS fight ---
  const measured = Object.keys(scores).map(styleDps).filter(v => v !== null)
  const avg = measured.length ? measured.reduce((a, b) => a + b, 0) / measured.length : null
  for (const s of Object.keys(scores)) {
    const d = styleDps(s)
    if (d === null || avg === null || avg === 0) continue
    const bonus = Math.max(-4, Math.min(3, (d - avg) / avg * 3))
    scores[s] += bonus
    if (bonus > 1) why[s] = `doing the most damage (${d.toFixed(1)}/s)`
  }
  // --- memory from past fights vs this kind of opponent ---
  const mem = settings.learn && settings.learn[opponentKey(t)]
  if (mem) {
    const best = Math.max(...Object.values(mem).map(m => m.dps))
    for (const [s, m] of Object.entries(mem)) {
      if (scores[s] === undefined || scores[s] < 0 || best <= 0) continue
      const bonus = (m.dps / best) * Math.min(2, m.n * 0.5) // up to +2, grows with experience
      scores[s] += bonus
      if (bonus > 1.2 && !why[s]) why[s] = 'worked well last time'
    }
  }

  // styles that just failed (watchdog) sit out for a bit
  for (const s of Object.keys(scores)) if ((styleBans.get(s) || 0) > now) scores[s] = -1
  let best = 'sword'
  for (const [s, v] of Object.entries(scores)) if (v > scores[best]) best = s
  return { best, scores, why }
}

// Strong mobs still get your chosen style; everything weaker is fought in AUTO
const STRONG_MOBS = new Set(['warden', 'wither', 'ender_dragon', 'elder_guardian', 'ravager', 'evoker',
  'piglin_brute', 'breeze', 'creaking', 'iron_golem'])
// big mobs are worth crystals / anchors / beds
function isBigMob (t) {
  if (t.type === 'player') return false
  return STRONG_MOBS.has(t.name) || (entityHealth(t) || 0) > 40
}

function styleFor (t) {
  if (t.type !== 'player' && !STRONG_MOBS.has(t.name)) return 'auto'
  return settings.style
}

// ---------------- LOCKED STYLE HELPERS ----------------
// what each style needs (gets refilled with /give when it runs out - the bot is OP)
const RESTOCK = {
  crystal: [['end_crystal', 64], ['obsidian', 64]],
  anchor: [['respawn_anchor', 32], ['glowstone', 64]],
  bed: [['red_bed', 8]],
  mace: [['mace', 1], ['wind_charge', 64]],
  bow: [['bow', 1], ['arrow', 128]],
  crossbow: [['crossbow', 1], ['arrow', 128]],
  trident: [['trident', 1]],
  axe: [['netherite_axe', 1]],
  spear: [['netherite_spear', 1]],
  uhc: [['cobweb', 32], ['netherite_sword', 1]],
  pot: [['netherite_sword', 1]]
}
let lastRestock = 0
let lastLockNote = 0
let lastLockReason = ''

function lockedProblem (style, t) {
  if (BOOM_SET.includes(style)) {
    if (!isOwner(t) && ownerAtRisk(t.position.offset(0, 0.5, 0), 6)) return 'owner'
    if (style === 'anchor' && inNether()) return 'dimension'
    if (style === 'bed' && dimension().includes('overworld')) return 'dimension'
    if (style === 'crystal' && !cfg.useCrystals) return 'disabled'
  }
  if (style === 'mace' && !cfg.useMace) return 'disabled'
  return 'items'
}

function holdLocked (style, t, now) {
  const why = lockedProblem(style, t)
  const note = (msg) => {
    if (why === lastLockReason && now - lastLockNote < 15000) return
    lastLockReason = why
    lastLockNote = now
    log(`Locked to ${style} but can't use it: ${msg}`)
    bot.chat(msg)
  }
  if (why === 'owner') {
    note(`${cfg.owner}, step back! You're too close - my ${style === 'crystal' ? 'crystals' : style + 's'} would blow you up.`)
  } else if (why === 'dimension') {
    note(style === 'anchor' ? 'Anchors don\'t explode in the Nether. Change my style with !style.'
      : 'Beds only explode in the Nether and the End. Change my style with !style.')
  } else if (why === 'disabled') {
    note(`${style} is turned off in config.js.`)
  } else if (now - lastRestock > 10000 && RESTOCK[style]) {
    lastRestock = now
    log(`Out of ${style} stuff - restocking`)
    ;(async () => {
      for (const [item, n] of RESTOCK[style]) {
        if (!isOp()) return
        if (countOf(item) < Math.min(n, 8)) { bot.chat(`/give ${bot.username} ${item} ${n}`); await sleep(300) }
      }
    })().catch(() => {})
  } else if (now - lastRestock > 4000) {
    note(`I'm out of ${style} items and can't restock (am I OP?). Give me some or change my style.`)
  }
  return style // stay locked - fightTick only uses this style's weapon
}

let lastUselessNote = null
function chooseStyle (t, now) {
  trackFight(t, now)
  const newTarget = t.id !== lastStyleTarget
  if (now - lastStyleThink < 1000 && !newTarget) return currentStyle
  lastStyleThink = now
  lastStyleTarget = t.id
  const wanted = styleFor(t)
  let pick
  let reason = ''
  if (wanted !== 'auto' && useless(wanted, t) && lastUselessNote !== t.id) {
    lastUselessNote = t.id
    log(`${wanted} can't hurt a ${t.name} (${mobInfo(t).tip || 'immune'}) - picking something that can`)
  }
  if (wanted !== 'auto' && !useless(wanted, t)) {
    // LOCKED style: never switch to another weapon. If it can't be used right now,
    // wait / restock / ask instead of falling back to AUTO.
    pick = canUseStyle(wanted, t) ? wanted : holdLocked(wanted, t, now)
  } else {
    const { best, scores, why } = autoPick(t)
    const cur = scores[currentStyle] ?? -1
    // Anti flip-flop: only switch mid-fight if the new style is clearly better
    // and we've given the current one a fair chance (unless it can't be used at all)
    const clearlyBetter = scores[best] - cur >= 1.5
    const gaveItAChance = now - styleSince >= 4000
    if (newTarget || cur < 0 || (clearlyBetter && gaveItAChance)) {
      pick = best
      reason = why[best] || ''
    } else {
      pick = currentStyle
    }
  }
  if (pick !== currentStyle) {
    const top = wanted === 'auto' ? ` (auto${reason ? ': ' + reason : ''})` : ''
    log(`Style: ${currentStyle} -> ${pick}${top}`)
    if (mode === 'fight' && t.type === 'player' && !newTarget) say(`Switching to ${pick}${reason ? ' - ' + reason : ''}.`)
    currentStyle = pick
    styleSince = now
  }
  return currentStyle
}

// Clickable buttons in chat - clicking one types the command, then press Enter
const STYLE_COLORS = {
  auto: 'aqua', crystal: 'light_purple', anchor: 'dark_purple', bed: 'red', mace: 'gold', sword: 'white',
  axe: 'gray', spear: 'yellow', bow: 'green', crossbow: 'dark_green', trident: 'dark_aqua', uhc: 'gold', pot: 'light_purple'
}
async function stylePrompt () {
  const who = cfg.owner
  // commands are limited to 256 characters, so 2 short buttons per line
  const btn = (s) => `{text:"[${s.toUpperCase()}] ",color:"${STYLE_COLORS[s] || 'white'}",click_event:{action:"suggest_command",command:"!style ${s}"}}`
  const lines = [`{text:"${cfg.username} style (now: ${settings.style}). Click one, then press Enter:",color:"gray"}`]
  for (let i = 0; i < STYLES.length; i += 2) {
    lines.push(`["",${STYLES.slice(i, i + 2).map(btn).join(',')}]`)
  }
  for (const l of lines) { bot.chat(`/tellraw ${who} ${l}`); await sleep(250) }
}

function setStyle (arg) {
  if (!arg) return stylePrompt()
  const s = arg.toLowerCase()
  if (!STYLES.includes(s)) return bot.chat(`Styles: ${STYLES.join(', ')}`)
  settings.style = s
  saveSettings()
  lastStyleThink = 0
  bot.chat(s === 'auto' ? 'Style: AUTO - I\'ll pick crystal, mace or sword myself.' : `Style locked to ${s.toUpperCase()}.`)
}

// ---------------- SEARCH ----------------
// Lost sight of the player? Run to where they were last seen (continuing in the direction
// they were running), then search in growing circles around that spot until found.
let lastSeen = null // { name, pos, vel, time }
let search = null // { point, radius, lastPick }

function rememberTarget (t) {
  if (t.type !== 'player') return
  const tr = tracks.get(t.id)
  lastSeen = { name: t.username, pos: t.position.clone(), vel: tr ? tr.vel.clone() : new Vec3(0, 0, 0), time: Date.now() }
}

function searchTo (point) {
  search.point = point
  search.lastPick = Date.now()
  bot.pathfinder.setGoal(new goals.GoalNearXZ(point.x, point.z, 2))
}

// returns true while still searching, false when it's time to give up
function searchTick (now) {
  if (!lastSeen || now - lastSeen.time > cfg.searchTimeMs) return false
  if (!search) {
    const v = lastSeen.vel
    const h = Math.hypot(v.x, v.z)
    const ahead = h > 0.05 ? lastSeen.pos.offset(v.x / h * 10, 0, v.z / h * 10) : lastSeen.pos
    search = { radius: 6 }
    bot.clearControlStates()
    chasing = false
    log(`Lost ${lastSeen.name} - searching (last seen ${lastSeen.pos.floored()})`)
    say(pick(['Where did you go?', 'You can run, but you can\'t hide.', 'I know you\'re close.']))
    searchTo(ahead)
    return true
  }
  const p = bot.entity.position
  const close = Math.hypot(search.point.x - p.x, search.point.z - p.z) < 3
  const stuck = !bot.pathfinder.isMoving() && now - search.lastPick > 3000
  if (close || stuck || now - search.lastPick > 15000) {
    search.radius = Math.min(cfg.searchMaxRadius, search.radius + 6)
    const a = Math.random() * Math.PI * 2
    searchTo(lastSeen.pos.offset(Math.cos(a) * search.radius, 0, Math.sin(a) * search.radius))
  }
  return true
}

function endSearch (found) {
  if (!search) return
  search = null
  bot.pathfinder.setGoal(null)
  if (found) {
    log(`Found ${found} again!`)
    say(pick(['Found you.', 'There you are.', 'Nice try hiding.']))
  }
}

// ---------------- RETREAT ----------------
// No totems left and low health -> run away, eat, come back when healed
let retreating = false
let retreatStart = 0
function totemsLeft () { return countOf('totem_of_undying') + (offhandTotem() ? 1 : 0) }

let retreatEnded = 0
let noPathAt = 0 // pathfinder said there's no way to get further away
bot.on('path_update', (r) => { if (retreating && r.status === 'noPath') noPathAt = Date.now() })
let retreatCheckPos = null
let retreatCheckAt = 0
const canHeal = () => !!(findItem(['enchanted_golden_apple', 'golden_apple']) || bestFood() || has('splash_potion'))

function endRetreat (why) {
  retreating = false
  retreatEnded = Date.now()
  bot.pathfinder.setGoal(null)
  chasing = false
  bot.clearControlStates()
  log(`Back in the fight (${why})`)
}

function retreatTick (t, now) {
  if (!retreating) {
    if (bot.health > cfg.retreatHealth) return false
    if (!canHeal()) return false // nothing to heal with -> running is pointless, fight to the end
    // a totem in hand + spares = it has our back: stay and fight (it eats under pressure instead)
    if (offhandTotem() && (totemsLeft() > 1 || bot.health > 4)) return false
    const s = safeToEat()
    if (s.safe) return false // safe right here -> just heal (the fight loop eats)
    // instant heal beats running
    if (maybeSplashHeal(now, cfg.retreatHealth + 2)) return false
    // running from something faster than us (warden, ravager...) just gets us hit in the back
    const tr = tracks.get(t.id)
    if (t.type !== 'player' && tr && Math.hypot(tr.vel.x, tr.vel.z) > 0.25 && t.position.distanceTo(bot.entity.position) < 6) return false
    // can't run again yet (just came back) -> splash a healing potion instead
    if (now - retreatEnded < 8000) {
      if (maybeSplashHeal(now, cfg.retreatHealth + 2)) log('Can\'t retreat again yet - potion instead')
      return false
    }
    retreating = true
    retreatStart = now
    retreatCheckPos = bot.entity.position.clone()
    retreatCheckAt = now
    log(`Low health (${Math.round(bot.health)}) and not safe to heal (${s.why}) - retreating`)
    say('Tactical retreat.')
    // pathfind AWAY from the target (goes around walls instead of running into them)
    chasing = false
    bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(t, 18)), true)
  }
  if (bot.health >= 16) { endRetreat('healed'); return false }
  if (now - retreatStart > 15000) { endRetreat('took too long'); return false }
  if (!canHeal() && !eating) { endRetreat('nothing left to heal with'); return false }
  const p = bot.entity.position
  const enemyDist = t.position.distanceTo(p)
  // splash potions are instant -> use them while running whenever health is low
  if (!eating && !busy && maybeSplashHeal(now, cfg.retreatHealth + 4)) return true
  // stuck (no way to run) or the run is over? never stand around doing nothing
  let stuck = false
  if (now - retreatCheckAt > 2000) {
    const moved = p.distanceTo(retreatCheckPos)
    retreatCheckPos = p.clone()
    retreatCheckAt = now
    stuck = moved < 1.5
  }
  if (stuck || noPathAt > retreatStart) {
    noPathAt = 0
    if (eating || busy) return true
    if (maybeSplashHeal(now, 19)) { log('Can\'t retreat any further - splash potion'); return true }
    if (enemyDist < 6) { endRetreat('cornered - fighting back'); return false }
    // enemy is still a bit away and there's nowhere to run: eat now (stops if they get close)
    log('Nowhere left to run - healing here')
    if (findItem(['enchanted_golden_apple', 'golden_apple'])) eatGapple()
    else { const f = bestFood(); if (f) eatItem(f); else { endRetreat('nothing to heal with here'); return false } }
    return true
  }
  if (eating || busy) return true
  if (enemyDist < 6 && now - lastWall > 800 && buildBlockItem()) retreatWall(t) // block them off first
  else if (safeToEat().safe) { // far enough away now -> heal
    if (findItem(['enchanted_golden_apple', 'golden_apple'])) eatGapple()
    else { const f = bestFood(); if (f) eatItem(f) }
  }
  return true
}

// ---------------- MOVEMENT ----------------
// how far away each style likes to fight from
function wantedDistance (t) {
  switch (currentStyle) {
    case 'crystal': {
      // no spot recently? move to fix it: too close (self damage) -> back off, out of reach -> get closer
      const recent = Date.now() - crystalNoSpotAt < 1500
      if (recent && crystalNoSpotWhy === 'self') return 4.6
      if (recent && crystalNoSpotWhy === 'reach') return 2.2
      // big hard-hitting mobs (warden...): stay outside their arms, crystals still reach them
      if (t && t.type !== 'player') return 4.2
      return cfg.crystalDistance
    }
    case 'anchor': case 'bed':
      return t && t.type !== 'player' ? 4.0 : cfg.crystalDistance
    case 'mace': return 2.0 // mace launches straight up, so start close
    case 'bow': case 'crossbow': return 13
    case 'trident': return 9
    default: return cfg.meleeDistance
  }
}

// Distance from the bot's eyes to the closest point of the target's hitbox
// (this is what the server checks, so hits from further than ~3 blocks don't count)
function reachTo (t) {
  const e = eye()
  const w = (t.width || 0.6) / 2
  const h = t.height || 1.8
  const p = t.position
  const cx = Math.max(p.x - w, Math.min(e.x, p.x + w))
  const cy = Math.max(p.y, Math.min(e.y, p.y + h))
  const cz = Math.max(p.z - w, Math.min(e.z, p.z + w))
  return Math.hypot(e.x - cx, e.y - cy, e.z - cz)
}
const MELEE_REACH = 2.9

function move (t, dist, now) {
  const boom = ['crystal', 'anchor', 'bed'].includes(currentStyle)
  const want = frustrated(now) && !boom ? 1.0 : wantedDistance(t)
  const heightGap = Math.abs(t.position.y - bot.entity.position.y)
  // far away, OR target is up on a ledge / down in a hole -> let the pathfinder walk there
  // ranged weapons shoot from far: only walk there if they're out of range or out of sight
  const needPath = RANGED[currentStyle]
    ? (dist > 40 || (dist > 8 && !canSee(t)))
    : (dist > Math.max(cfg.chaseDistance, want + 4) || (heightGap > 1.5 && dist < 12))
  if (needPath) {
    if (!chasing) {
      bot.clearControlStates()
      bot.pathfinder.setGoal(new goals.GoalFollow(t, heightGap > 1.5 ? 1 : 3), true)
      chasing = true
    }
    return
  }
  if (chasing) { bot.pathfinder.setGoal(null); chasing = false }

  bot.lookAt(predictPos(t, 1).offset(0, (t.height || 1.8) * 0.8, 0), true).catch(() => {})
  // sitting in our own obsidian surround while crystalling a player in range? stay in the hole
  if (boom && t.type === 'player' && dist <= 6) {
    const feet = bot.entity.position.floored()
    if (SIDES.every(s => !replaceable(feet.plus(s)))) {
      for (const c of ['forward', 'back', 'left', 'right', 'sprint']) bot.setControlState(c, false)
      return
    }
  }
  const forward = dist > want + 0.3
  bot.setControlState('forward', forward)
  bot.setControlState('back', dist < want - 0.8)
  bot.setControlState('sprint', forward && now > noSprintUntil && !eating)

  // Strafe only while waiting. When the attack is ready, walk STRAIGHT in and hit -
  // circling while attacking was making it drift out of reach.
  const attackReady = now - lastAttack >= weaponCooldown()
  const committing = attackReady && reachTo(t) < 4.5 && !RANGED[currentStyle]
  if (now > strafeSwitchAt) {
    strafeDir = Math.random() < 0.5 ? -1 : 1
    strafeSwitchAt = now + 500 + Math.random() * 1000
  }
  const strafe = cfg.strafe && !committing && !frustrated(now)
  bot.setControlState('left', strafe && strafeDir < 0)
  bot.setControlState('right', strafe && strafeDir > 0)
}

// ---------------- WATCHDOG ----------------
// No hit landed for a while? Stop circling: charge straight at the target and try a different style.
let lastHitLanded = 0
let watchTarget = null
let frustratedUntil = 0
const styleBans = new Map() // style -> banned until (ms)
const frustrated = (now) => now < frustratedUntil

function watchdog (t, dist, now) {
  if (watchTarget !== t.id) { watchTarget = t.id; lastHitLanded = now; return }
  if (dist > 10 || RANGED[currentStyle] || maceActive || comboActive) return
  if (now - lastHitLanded < 7000) return
  lastHitLanded = now // only trigger once per 7 s
  frustratedUntil = now + 4000
  const locked = styleFor(t) !== 'auto'
  if (!locked && currentStyle !== 'sword') {
    styleBans.set(currentStyle, now + 20000)
    lastStyleThink = 0 // re-pick right away
  }
  log(`No hits on ${targetName} for 7s - charging in${!locked && currentStyle !== 'sword' ? `, dropping ${currentStyle} for 20s` : ''}`)
}

// any damage to the current target counts as progress
bot.on('entityHurt', (e) => {
  if (targetId !== null ? e.id === targetId : (e.type === 'player' && e.username === targetName)) lastHitLanded = Date.now()
})

// ---------------- FIGHT LOOP ----------------
function fightTick () {
  const t = getTarget()
  if (!t) return handleLostTarget()
  lostSince = 0
  trackTarget(t)
  if (search) endSearch(t.type === 'player' ? t.username : t.name)
  rememberTarget(t)
  if (maceActive || comboActive) return // a combo is driving the bot right now

  const now = Date.now()
  const dist = bot.entity.position.distanceTo(t.position)

  if (retreatTick(t, now)) return
  watchdog(t, dist, now)
  const style = chooseStyle(t, now)
  const locked = styleFor(t) !== 'auto' // you picked a style with !style - use ONLY that
  move(t, dist, now)

  // ranged styles work from far away
  if (RANGED[style]) {
    if (busy || eating) return
    if (maybeSplashHeal(now)) return
    if (rangedReady(style, now)) return startCombo(rangedCombo(style))
    // trident in auto: stab up close while it's in hand
    if (style === 'trident' && reachTo(t) <= MELEE_REACH && now - lastAttack >= weaponCooldown()) {
      return melee(t, now, findItem(['trident']))
    }
    return
  }
  if (style === 'uhc' && dist > 8 && projectilesWork(t) && has('bow') && arrows() && rangedReady('bow', now) && !busy && !eating) {
    return startCombo(rangedCombo('bow'))
  }
  if (style === 'spear' && spearChargeReady(dist, now) && !busy && !eating) return startCombo(spearCharge())
  if (dist > 6) { if (!busy && !eating) maybeSplashHeal(now); return }

  breakCrystalsNear(t, now)
  if (busy || eating) return

  if (maybeSplashHeal(now)) return
  if (bot.health <= cfg.gappleAtHealth && now - lastGapple > cfg.gappleCooldownMs &&
      findItem(['enchanted_golden_apple', 'golden_apple'])) {
    const s = safeToEat()
    if (s.safe) { unsafeSince = 0; eatGapple(); return }
    if (!unsafeSince) unsafeSince = now
    logUnsafe(s.why)
    // not safe yet: wall them off if they're close, otherwise keep fighting until it is
    if (dist < 5 && now - lastWall > 1500 && buildBlockItem()) { retreatWall(t); return }
    // never safe for a while, low, and a totem is up? Eat anyway like a real crystal PvPer -
    // the totem covers the risk; never healing at all is what got it killed by wardens
    if (now - unsafeSince > 3000 && bot.health <= 8 && offhandTotem()) {
      log(`Eating under pressure (HP ${Math.round(bot.health)}, totem up)`)
      unsafeSince = 0
      lastGapple = now
      eatItem(findItem(['enchanted_golden_apple', 'golden_apple']), true)
      return
    }
  } else unsafeSince = 0

  if (style === 'mace' && maceReady(t, dist, now)) {
    maceCombo()
    return
  }
  // out of wind charges: build a pillar and drop on them instead
  if ((style === 'mace' || (style === 'sword' && !locked)) && pillarMaceReady(t, dist, now)) {
    pillarMace()
    return
  }

  // cage them in so they can't run (close-range styles; explosive styles need open sides)
  if (TRAP_STYLES.has(style) && trapReady(t, dist, now)) return startCombo(trapTarget(t))

  // explosive styles
  if (BOOM_SET.includes(style) && surroundReady(t, dist, now)) { selfSurround(); return }
  if (style === 'crystal') {
    if (locked) { // crystals only, never the sword
      if (crystalReady(t, dist, now)) startCrystal(t)
      return
    }
    if (crystalReady(t, dist, now) && crystalFailStreak < 3) return startCrystal(t)
  }
  if (style === 'anchor' || style === 'bed') {
    if (bombReady(style, dist, now)) return startCombo(bombCombo(style, t))
    if (locked) return // bombs only
  }

  // UHC tricks: cobweb trap + lava
  if (style === 'uhc' && uhcTricks(t, dist, now)) return

  const meleeReady = now - lastAttack >= weaponCooldown()
  if (reachTo(t) <= MELEE_REACH && meleeReady) return melee(t, now, styleWeapon(style, locked))

  // no good crystal spot right now? keep retrying every so often
  if (style === 'crystal' && crystalReady(t, dist, now)) startCrystal(t)
}

function startCombo (promise) {
  // the combo sets comboActive itself; just catch errors
  promise.catch(e => log('Combo error:', e.message))
}

function startCrystal (t) {
  busy = true
  crystalCombo(t)
    .catch(e => log('Crystal error:', e.message))
    .finally(() => { busy = false })
}

function handleLostTarget () {
  if (targetId !== null || huntKind) { // target died / despawned / out of sight
    if (huntKind) {
      if (Date.now() - lastScan > 400) huntNext()
      return
    }
    log(`${targetName} is gone.`)
    return stopAll()
  }
  if (!findPlayerKey(targetName)) {
    log(`${targetName} left the game.`)
    return stopAll()
  }
  // still online but out of sight -> go looking for them
  if (lastSeen && lastSeen.name === targetName && searchTick(Date.now())) return
  if (!lastSeen) { // never saw them at all (e.g. too far when the fight started)
    if (!lostSince) { lostSince = Date.now(); log(`Can't see ${targetName}, waiting...`) }
    if (Date.now() - lostSince < 30000) return
  }
  bot.chat(`Lost ${targetName}. Searched everywhere - they got away.`)
  stopAll()
}

// ---------------- MODES ----------------
function startFight (name) {
  if (!name) return bot.chat('Who? Use !fight <player or mob>')
  if (/^(entit(y|ies)|entites|entitys|mobs|all)$/i.test(name)) {
    stopAll()
    huntKind = 'mobs'
    mode = 'fight'
    say('Clearing every mob around here.')
    return huntNext()
  }
  const key = findPlayerKey(name)
  if (!key) {
    // not a player - try a mob type, e.g. "!fight zombie"
    const type = name.toLowerCase()
    const mob = bot.nearestEntity(e => e.type !== 'player' && e.name === type &&
      e.position.distanceTo(bot.entity.position) < 48)
    if (!mob) return bot.chat(`No ${name} nearby and no player called ${name}.`)
    stopAll()
    targetId = mob.id
    targetName = type
    mode = 'fight'
    log('Fighting mob', type)
    say(pick(LINES.start))
    return
  }
  if (key === bot.username) return bot.chat('I\'m not fighting myself.')
  stopAll()
  targetName = key
  mode = 'fight'
  log('Fighting', key)
  say(pick(LINES.start))
}

// Hunt modes: go for the closest target, then the next one
//  'mobs'       (!fight entities) - every mob except pets/villagers/golems, stops when none are left
//  'everything' (!kill)           - every player and mob it can SEE except the owner, never stops
function huntNext () {
  lastScan = Date.now()
  const me = bot.entity.position
  const next = bot.nearestEntity(e => {
    if (e === bot.entity || e.isValid === false) return false
    if (e.position.distanceTo(me) > 32) return false
    if (huntKind === 'mobs') return MOB_TYPES.has(e.type) && !SPARE.has(e.name)
    // everything
    if (e.type === 'player') return e.username !== bot.username && !isOwner(e) && canSee(e)
    return MOB_TYPES.has(e.type) && canSee(e)
  })
  if (!next) {
    if (targetId !== null) { bot.clearControlStates(); bot.pathfinder.setGoal(null); chasing = false }
    targetId = null
    if (huntKind === 'mobs') {
      bot.chat('No mobs left nearby. Area cleared.')
      stopAll()
      return
    }
    // 'everything': nobody visible -> search for the last player it was fighting
    if (lastSeen && !searchTick(Date.now())) { endSearch(); lastSeen = null }
    return
  }
  if (next.id === targetId) return
  targetId = next.id
  targetName = next.type === 'player' ? next.username : next.name
  lostSince = 0
  log('Hunting', targetName)
}

function startKillAll () {
  stopAll()
  huntKind = 'everything'
  mode = 'fight'
  log('KILL MODE: attacking everything except', cfg.owner)
  say('Blood for the Blood God! Nobody is safe.')
  huntNext()
}

// ---------------- BLOCKS FOR BUILDING / BRIDGING ----------------
const BUILD_EXCLUDE = new Set(['obsidian', 'respawn_anchor', 'glowstone', 'tnt', 'crafting_table', 'furnace',
  'chest', 'barrel', 'bedrock', 'ancient_debris', 'sand', 'gravel', 'red_sand', 'cobweb'])
function buildBlockItem () {
  return items().find(i => {
    const b = bot.registry.blocksByName[i.name]
    return b && b.boundingBox === 'block' && !BUILD_EXCLUDE.has(i.name) && !i.name.endsWith('_ore') &&
      !i.name.includes('shulker') && !i.name.endsWith('_bed') && !i.name.endsWith('_block')
  }) || items().find(i => i.name === 'obsidian') // last resort
}
async function ensureBuildBlocks () {
  if (buildBlockItem()) return true
  bot.chat(`/give ${bot.username} cobblestone 64`) // works because the bot is OP
  await sleep(800)
  return !!buildBlockItem()
}
function facingDir (entity) { // nearest of north/south/east/west the entity is looking
  const fx = -Math.sin(entity.yaw)
  const fz = -Math.cos(entity.yaw)
  return Math.abs(fx) > Math.abs(fz) ? new Vec3(Math.sign(fx), 0, 0) : new Vec3(0, 0, Math.sign(fz))
}
const DIRS = { north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), east: new Vec3(1, 0, 0), west: new Vec3(-1, 0, 0) }
const replaceable = (pos) => {
  const b = bot.blockAt(pos)
  return !!b && (b.boundingBox === 'empty' || ['water', 'lava', 'short_grass', 'tall_grass', 'snow'].includes(b.name))
}

// ---------------- BUILDING IN FIGHTS ----------------
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
const NEIGHBORS = [new Vec3(0, -1, 0), ...SIDES, new Vec3(0, 1, 0)]
const TRAP_STYLES = new Set(['sword', 'axe', 'spear', 'mace', 'uhc', 'pot'])
let lastTrap = 0
let lastPillar = 0
let lastWall = 0

// place one block at pos (against any solid neighbor). prefer = item name to use first
async function placeAt (pos, prefer) {
  if (!replaceable(pos)) return false
  if (entityInBox(pos, pos.offset(1, 1, 1))) return false
  let ref = null
  let face = null
  for (const n of NEIGHBORS) {
    const b = bot.blockAt(pos.plus(n))
    if (b && b.boundingBox === 'block') { ref = b; face = n.scaled(-1); break }
  }
  if (!ref) return false
  const item = (prefer && items().find(i => i.name === prefer)) || buildBlockItem()
  if (!item) return false
  await holdItem(item)
  await Promise.race([bot.placeBlock(ref, face).catch(() => {}), sleep(250)])
  return !replaceable(pos)
}

// --- SELF SURROUND: obsidian around our own feet (what real crystal PvPers do) ---
// Blocks the enemy from putting crystals right next to our feet, which is where they do the most damage.
let lastSurround = 0
function surroundReady (t, dist, now) {
  if (!cfg.fightBuilding || t.type !== 'player' || now - lastSurround < 2500 || !bot.entity.onGround) return false
  if (dist < 2 || dist > 8 || !has('obsidian')) return false
  const held = t.equipment && t.equipment[0] ? t.equipment[0].name : ''
  const dangerous = held === 'end_crystal' || held === 'respawn_anchor' || held === 'obsidian' ||
    Object.values(bot.entities).some(e => isCrystal(e) && e.position.distanceTo(bot.entity.position) < 6)
  if (!dangerous) return false
  const feet = bot.entity.position.floored()
  return SIDES.some(s => replaceable(feet.plus(s)))
}
async function selfSurround () {
  lastSurround = Date.now()
  busy = true
  try {
    // center on the block first so the obsidian can go on all 4 sides
    const p = bot.entity.position
    const f = p.floored()
    if (Math.abs(p.x - (f.x + 0.5)) > 0.2 || Math.abs(p.z - (f.z + 0.5)) > 0.2) {
      bot.clearControlStates()
      await bot.lookAt(f.offset(0.5, 0, 0.5), true)
      bot.setControlState('sneak', true)
      bot.setControlState('forward', true)
      for (let i = 0; i < 6; i++) {
        await bot.waitForTicks(1)
        const q = bot.entity.position
        if (Math.abs(q.x - (f.x + 0.5)) < 0.2 && Math.abs(q.z - (f.z + 0.5)) < 0.2) break
      }
      bot.clearControlStates()
    }
    let n = 0
    for (const s of SIDES) if (await placeAt(f.plus(s), 'obsidian')) n++
    if (n) log(`Surrounded myself (${n} obsidian)`)
  } catch (e) {} finally { busy = false }
}

// --- TRAP: cage the target (feet + head level on all 4 sides) so they can't run ---
function trapReady (t, dist, now) {
  if (!cfg.fightBuilding || now - lastTrap < 9000 || !t.onGround || reachTo(t) > 4.5) return false
  const tr = tracks.get(t.id)
  if (tr && Math.hypot(tr.vel.x, tr.vel.z) > 0.2) return false // too fast to trap
  if (!buildBlockItem()) return false
  // only worth it if there are open sides to close
  const feet = t.position.floored()
  return SIDES.some(s => replaceable(feet.plus(s)) || replaceable(feet.plus(s).offset(0, 1, 0)))
}

async function trapTarget (t) {
  comboActive = true
  lastTrap = Date.now()
  try {
    bot.clearControlStates()
    const feet = t.position.floored()
    const prefer = countOf('obsidian') > 16 ? 'obsidian' : null // obsidian is hard to break out of
    let placed = 0
    for (const y of [0, 1]) { // feet level first, then head level (it rests on the feet-level block)
      for (const s of SIDES) {
        const tt = getTarget()
        if (!tt || tt.position.floored().distanceTo(feet) > 0.5) break // they moved
        if (await placeAt(feet.plus(s).offset(0, y, 0), prefer)) placed++
      }
    }
    if (placed) log(`Trapped ${targetName} (${placed} blocks)`)
    if (placed >= 4 && t.type === 'player') say('Stay right there.')
  } catch (e) {
    log('Trap error:', e.message)
  } finally {
    comboActive = false
  }
}

// --- PILLAR MACE: no wind charges? tower up next to them and drop with the mace ---
function pillarMaceReady (t, dist, now) {
  if (!cfg.fightBuilding || maceActive || comboActive || now - lastPillar < 6000) return false
  if (!has('mace') || has('wind_charge') || dist > 3.5 || !bot.entity.onGround || !openSky()) return false
  return !!buildBlockItem()
}

async function pillarMace () {
  maceActive = true
  lastPillar = Date.now()
  try {
    bot.clearControlStates()
    const base = bot.entity.position.floored()
    let height = 0
    for (let i = 0; i < 4; i++) { // jump + place under feet, 4 times
      await bot.look(bot.entity.yaw, -Math.PI / 2, true)
      bot.setControlState('jump', true)
      const startY = bot.entity.position.y
      for (let k = 0; k < 10 && bot.entity.position.y < startY + 1.05; k++) await bot.waitForTicks(1)
      bot.setControlState('jump', false)
      if (await placeAt(base.offset(0, i, 0))) height++
      else break
      await bot.waitForTicks(2)
    }
    log(`Pillared ${height} blocks for a mace drop`)
    if (height >= 2) {
      await holdItem(findItem(['mace']))
      await smashLoop(4000, true) // step off toward the target and smash
    }
  } catch (e) {
    log('Pillar error:', e.message)
  } finally {
    bot.clearControlStates()
    maceActive = false
  }
}

// --- RETREAT WALLS: drop blocks between us and the enemy while running ---
async function retreatWall (t) {
  const now = Date.now()
  if (!cfg.fightBuilding || now - lastWall < 800 || busy || eating) return
  lastWall = now
  const p = bot.entity.position
  const dx = t.position.x - p.x
  const dz = t.position.z - p.z
  const step = Math.abs(dx) > Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz))
  const spot = p.floored().plus(step)
  busy = true
  try {
    await placeAt(spot)
    await placeAt(spot.offset(0, 1, 0))
  } catch (e) {} finally { busy = false }
}

// --- WATER CLUTCH: falling far? place water right before landing, then scoop it up ---
let fallStartY = null
let clutching = false
function waterClutchTick () {
  if (!cfg.waterClutch || clutching || !bot.entity) return
  const e = bot.entity
  if (e.onGround || e.isInWater) { fallStartY = e.position.y; return }
  if (fallStartY === null || e.position.y > fallStartY) fallStartY = e.position.y
  const fallen = fallStartY - e.position.y
  if (fallen < 4 || e.velocity.y > -0.5 || inNether() || !has('water_bucket')) return
  // how far is the ground?
  const feet = e.position.floored()
  let groundY = null
  for (let k = 1; k <= 4; k++) {
    const b = bot.blockAt(feet.offset(0, -k, 0))
    if (b && b.boundingBox === 'block') { groundY = feet.y - k; break }
  }
  if (groundY === null || e.position.y - (groundY + 1) > 3) return
  clutching = true
  ;(async () => {
    try {
      await holdItem(items().find(i => i.name === 'water_bucket'))
      await bot.look(bot.entity.yaw, -Math.PI / 2, true)
      bot.activateItem()
      log(`Water clutch! (fell ${fallen.toFixed(1)} blocks)`)
      for (let k = 0; k < 40 && !bot.entity.onGround && !bot.entity.isInWater; k++) await bot.waitForTicks(1)
      await bot.waitForTicks(3)
      // scoop it back up
      const water = bot.findBlock({ matching: b => b.name === 'water', maxDistance: 3 })
      const bucket = items().find(i => i.name === 'bucket')
      if (water && bucket) {
        await holdItem(bucket)
        await bot.lookAt(water.position.offset(0.5, 0.2, 0.5), true)
        bot.activateItem()
      }
    } catch (err) {} finally { clutching = false; fallStartY = null }
  })()
}

// ---------------- FAST BRIDGE ----------------
// Walks backwards off the edge while sneaking (so it never falls) and places a block
// under the next spot every time it reaches the edge - like a player speed-bridging.
let bridging = false
async function fastBridge (n, dir) {
  if (bridging) return
  stopAll()
  mode = 'bridge'
  bridging = true
  let placed = 0
  try {
    if (!(await ensureBuildBlocks())) return bot.chat('I have no blocks to bridge with.')
    const yaw = Math.atan2(dir.x, dir.z) // face AWAY from where we're going (walk backwards)
    const pitch = -1.35 // look down at the edge (~77 degrees)
    await bot.look(yaw, pitch, true)
    const start = Date.now()
    const startY = bot.entity.position.y
    let placing = false
    let lastProgress = Date.now()
    let lastPlaced = 0
    let fails = 0
    log(`Bridging ${n} blocks ${Object.keys(DIRS).find(k => DIRS[k].equals(dir)) || ''}`)
    while (bridging && placed < n && Date.now() - start < n * 1200 + 5000) {
      await bot.waitForTicks(1)
      if (placed !== lastPlaced) { lastPlaced = placed; lastProgress = Date.now(); fails = 0 }
      if (Date.now() - lastProgress > 8000) { // stuck - don't stand at the edge for minutes
        log(`Bridge stuck: no block placed for 8s (${fails} failed tries, on ground: ${bot.entity.onGround})`)
        bot.chat('Bridge is stuck - stopping.')
        break
      }
      if (bot.entity.position.y < startY - 1.5) { log('Fell off the bridge'); break }
      const feet = bot.entity.position.floored()
      // the first missing block along the direction, under our feet level
      let target = null
      for (let k = 0; k <= 1; k++) {
        const p = feet.offset(dir.x * k, -1, dir.z * k)
        if (replaceable(p)) { target = p; break }
      }
      bot.setControlState('back', true)
      bot.setControlState('sneak', !!target) // only sneak at the edge -> fast, but never falls off
      if (!target || placing) continue
      const ref = bot.blockAt(target.minus(dir))
      if (!ref || ref.boundingBox !== 'block') continue
      placing = true
      ;(async () => {
        try {
          let blk = buildBlockItem()
          if (!blk && await ensureBuildBlocks()) blk = buildBlockItem()
          if (!blk) { bridging = false; return }
          await holdItem(blk)
          let err = ''
          await Promise.race([bot.placeBlock(ref, dir).catch((e) => { err = e.message }), sleep(250)])
          if (!replaceable(target)) placed++
          else if (++fails % 5 === 1) log(`Bridge place failed at ${target}${err ? ': ' + err : ''}`)
          await bot.look(yaw, pitch, true)
        } finally { placing = false }
      })()
    }
  } finally {
    bridging = false
    bot.clearControlStates()
    if (mode === 'bridge') mode = 'idle'
    log(`Bridge done: ${placed} blocks`)
  }
  bot.chat(`Bridged ${placed} blocks.`)
}

// ---------------- !build <description> ----------------
let building = false
let cancelBuild = false
let lastBuild = null // what was there before, for !undo

// one /fill per straight run of the same block (much faster than one block at a time)
function toCommands (world) {
  const rows = new Map()
  for (const b of world) {
    const k = `${b.pos.y}|${b.pos.z}|${b.name}`
    if (!rows.has(k)) rows.set(k, [])
    rows.get(k).push(b.pos.x)
  }
  const cmds = []
  for (const [k, xs] of rows) {
    const [y, z, name] = k.split('|')
    xs.sort((a, b) => a - b)
    let s = xs[0]
    let p = xs[0]
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i] === p + 1) { p = xs[i]; continue }
      cmds.push({ y: +y, c: s === p ? `/setblock ${s} ${y} ${z} ${name}` : `/fill ${s} ${y} ${z} ${p} ${y} ${z} ${name}` })
      if (i < xs.length) { s = xs[i]; p = xs[i] }
    }
  }
  return cmds.sort((a, b) => a.y - b.y).map(o => o.c) // bottom to top, like building for real
}

async function runCommands (cmds) {
  if (!isOp()) { bot.chat('I need OP to build. /op ' + bot.username); return false }
  for (const c of cmds) {
    if (cancelBuild) return false
    bot.chat(c)
    await sleep(cfg.buildDelayMs)
  }
  return true
}

async function buildFromText (text) {
  const shapes = builder.SHAPE_NAMES.join(', ')
  if (!text) return bot.chat(`Describe it! Like: ${cfg.prefix}build a spruce house 9x7 with a stone roof. Shapes: ${shapes}`)
  if (building) return bot.chat(`Still building - ${cfg.prefix}stop to cancel.`)
  const spec = builder.parse(text, bot.registry.blocksByName)
  if (!spec.shape) return bot.chat(`I don't know how to build that yet. I can build: ${shapes}`)
  let blocks
  try { blocks = builder.generate(spec) } catch (e) { return bot.chat(`Can't build that: ${e.message}`) }

  // build in front of the owner (or the bot), facing the way they look
  const anchor = ownerEntity() || bot.entity
  const fwd = facingDir(anchor)
  const right = new Vec3(-fwd.z, 0, fwd.x)
  const origin = anchor.position.floored().plus(fwd.scaled(2))
  const world = []
  const before = []
  for (const b of blocks) {
    const pos = origin.offset(right.x * b.x + fwd.x * b.z, b.y, right.z * b.x + fwd.z * b.z)
    const old = bot.blockAt(pos)
    const oldName = old ? old.name : 'air'
    if (b.name === 'air' && (oldName === 'air' || oldName === 'cave_air')) continue // already empty
    world.push({ pos, name: b.name })
    before.push({ pos, name: oldName })
  }
  lastBuild = before
  stopAll()
  mode = 'build'
  building = true
  cancelBuild = false
  const what = `${spec.main ? spec.main.replace(/_/g, ' ') + ' ' : ''}${spec.shape}`
  log(`Building ${what}: ${world.length} blocks (from "${text}")`)
  bot.chat(`Building a ${what} (${world.length} blocks)...`)
  let ok = false
  try { ok = await runCommands(toCommands(world)) } finally {
    building = false
    if (mode === 'build') mode = 'idle'
  }
  bot.chat(ok ? `Done! Type ${cfg.prefix}undo if you don't like it.` : `Build stopped. ${cfg.prefix}undo removes what I built.`)
}

async function undoBuild () {
  if (!lastBuild) return bot.chat('Nothing to undo.')
  if (building) return bot.chat('Still building.')
  const restore = lastBuild
  lastBuild = null
  mode = 'build'
  building = true
  cancelBuild = false
  bot.chat('Undoing the last build...')
  try { await runCommands(toCommands(restore)) } finally {
    building = false
    if (mode === 'build') mode = 'idle'
  }
  bot.chat('Undone.')
}

// ---------------- !doit : act on its own ----------------
function startDoit () {
  stopAll()
  mode = 'doit'
  log('DOIT mode: fighting mobs, following owner, mining, eating')
  bot.chat('On it. I\'ll fight mobs, follow you, mine ores and eat on my own.')
}

// ---------------- !protect : bodyguard for the owner ----------------
// Stays next to the owner. Attacks hostile mobs that get close to the owner,
// and any player (or mob) that hurts the owner.
let lastProtectThink = 0

function startProtect () {
  if (!OWNER_SET) return bot.chat('Set the owner in config.js first.')
  stopAll()
  mode = 'protect'
  log('PROTECT mode: guarding', cfg.owner)
  bot.chat(`Bodyguard mode. Nobody touches ${cfg.owner}.`)
}

function protectTick () {
  const owner = ownerEntity()
  // fighting someone who threatened the owner
  if (targetId !== null) {
    const t = getTarget()
    const tooFar = t && owner && t.position.distanceTo(owner.position) > 24 // don't chase forever
    if (!t || tooFar) {
      targetId = null
      targetName = null
      bot.clearControlStates()
      bot.pathfinder.setGoal(null)
      chasing = false
      return
    }
    return fightTick()
  }
  if (eating || busy || collecting || tossing) return
  const now = Date.now()
  if (now - lastProtectThink < 250) return
  lastProtectThink = now
  if (!owner) return // owner not nearby/online - wait

  // hostile mobs close to the owner (the closest one to the OWNER first)
  let threat = null
  let best = Infinity
  for (const e of Object.values(bot.entities)) {
    if (!isThreat(e)) continue
    const d = e.position.distanceTo(owner.position)
    if (d < 12 && d < best) { best = d; threat = e }
  }
  if (threat) return defend(threat, 'is near')

  if (maybeEatFood()) return

  // stay close to the owner
  if (owner.position.distanceTo(bot.entity.position) > 4) {
    bot.pathfinder.setGoal(new goals.GoalFollow(owner, 2), true)
  }
}

function defend (e, why) {
  if (targetId === e.id) return
  targetId = e.id
  targetName = e.type === 'player' ? e.username : e.name
  lostSince = 0
  bot.pathfinder.setGoal(null)
  log(`Protecting ${cfg.owner}: ${targetName} ${why}`)
  if (e.type === 'player') say(`Back off from ${cfg.owner}, ${targetName}.`)
}

// The owner got hurt -> find who did it
bot.on('entityHurt', (e) => {
  if (mode !== 'protect' || !isOwner(e)) return
  const now = Date.now()
  const attacker = bot.nearestEntity(en => en !== bot.entity && !isOwner(en) &&
    (en.type === 'player' || MOB_TYPES.has(en.type)) &&
    now - (lastSwing.get(en.id) || 0) < 700 &&
    en.position.distanceTo(e.position) < 6)
  if (attacker) return defend(attacker, `hit ${cfg.owner}!`)
  // no swing seen (arrows, explosions...) -> closest hostile mob or player to the owner
  const near = bot.nearestEntity(en => en !== bot.entity && !isOwner(en) &&
    (isThreat(en) || en.type === 'player') && en.position.distanceTo(e.position) < 16)
  if (near) defend(near, `probably hurt ${cfg.owner}`)
})

function isThreat (e) {
  if (e === bot.entity || DONT_PROVOKE.has(e.name)) return false
  return e.type === 'hostile' || HOSTILE_EXTRA.has(e.name)
}

function doitTick () {
  // 1. busy fighting a mob
  if (targetId !== null) {
    if (!getTarget()) {
      targetId = null
      targetName = null
      bot.clearControlStates()
      bot.pathfinder.setGoal(null)
      chasing = false
      return
    }
    return fightTick()
  }
  if (doitBusy || eating || busy || collecting || tossing) return
  const now = Date.now()
  if (now - lastDoitThink < 400) return
  lastDoitThink = now
  const me = bot.entity.position

  // 2. mobs nearby -> kill them
  const mob = bot.nearestEntity(e => isThreat(e) && e.position.distanceTo(me) < 16 && canSee(e))
  if (mob) {
    targetId = mob.id
    targetName = mob.name
    lostSince = 0
    log('Doit: fighting', mob.name)
    return
  }

  // 3. hungry -> eat
  if (maybeEatFood()) return

  // 3b. obsidian / crystals / etc. on the ground -> grab them (dropping spare totems if full)
  if (maybeCollectNeeded()) return

  // 4. owner far away -> follow
  const owner = ownerEntity()
  if (owner && owner.position.distanceTo(me) > 7) {
    bot.pathfinder.setGoal(new goals.GoalFollow(owner, 3), true)
    return
  }

  // 5. near the owner -> mine ores around
  const ore = findOre()
  if (ore) {
    doitBusy = true
    mineBlock(ore).catch(e => log('Mining failed:', e.message)).finally(() => { doitBusy = false })
  }
}

function findOre () {
  const ids = bot.registry.blocksArray
    .filter(b => b.name.endsWith('_ore') || b.name === 'ancient_debris')
    .map(b => b.id)
  const now = Date.now()
  const positions = bot.findBlocks({ matching: ids, maxDistance: 10, count: 20 })
  for (const pos of positions) {
    const key = `${pos.x},${pos.y},${pos.z}`
    if (now - (badOres.get(key) || 0) < 60000) continue
    // only ores you can actually see (touching air), so it doesn't dig through walls
    const exposed = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([x, y, z]) => isAir(pos.offset(x, y, z)))
    if (exposed) return bot.blockAt(pos)
  }
  return null
}

const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new Error('timeout') })])

async function mineBlock (block) {
  const pos = block.position
  const key = `${pos.x},${pos.y},${pos.z}`
  try {
    log('Mining', block.name)
    if (eye().distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.3) {
      await withTimeout(bot.pathfinder.goto(new goals.GoalLookAtBlock(pos, bot.world, { reach: 4 })), 10000)
    }
    const fresh = bot.blockAt(pos)
    if (!fresh || fresh.name !== block.name) return
    const pick = findItem(PICKAXES)
    if (pick) await holdItem(pick)
    if (!bot.canDigBlock(fresh)) throw new Error('can\'t dig it')
    await bot.dig(fresh, true)
    // walk onto the spot to pick up the drops
    await withTimeout(bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 1)), 4000).catch(() => {})
  } catch (e) {
    badOres.set(key, Date.now())
    bot.pathfinder.setGoal(null)
    throw e
  }
}

function nearestEnemyName () {
  const e = bot.nearestEntity(en => en.type === 'player' && en.username !== bot.username &&
    !(OWNER_SET && en.username === cfg.owner))
  return e ? e.username : null
}

function startFollow (name) {
  const key = findPlayerKey(name)
  const ent = key && bot.players[key].entity
  if (!ent) return bot.chat('I can\'t see you.')
  stopAll()
  mode = 'follow'
  bot.pathfinder.setGoal(new goals.GoalFollow(ent, 2), true)
}

function comeTo (name) {
  const key = findPlayerKey(name)
  const ent = key && bot.players[key].entity
  if (!ent) return bot.chat('I can\'t see you.')
  stopAll()
  const p = ent.position
  bot.pathfinder.setGoal(new goals.GoalNear(p.x, p.y, p.z, 1))
}

function stopAll () {
  mode = 'idle'
  targetName = null
  targetId = null
  huntKind = null
  doitBusy = false
  saveLearning() // remember what worked in this fight
  fightStats = new Map()
  statsTarget = null
  statsKey = null
  retreating = false
  bridging = false
  cancelBuild = true
  search = null
  lastSeen = null
  crystalFailStreak = 0
  bestCrystalDmgSeen = null
  tracks.clear()
  chasing = false
  busy = false
  lostSince = 0
  bot.pathfinder.setGoal(null)
  bot.clearControlStates()
}

// /give a full kit (the bot must be OP for this)
// ---- OP status + spam-safe commands ----
// The server tells every player their permission level (entity status 24..28 = level 0..4).
// Without OP, /give does nothing AND every command counts as chat spam -> "Kicked for spamming".
let opLevel = -1 // -1 = not told yet
bot._client.on('entity_status', (p) => {
  if (!bot.entity || p.entityId !== bot.entity.id) return
  if (p.entityStatus >= 24 && p.entityStatus <= 28) {
    const lvl = p.entityStatus - 24
    if (lvl !== opLevel) log(lvl >= 2 ? `I'm OP (level ${lvl})` : 'I am NOT OP - no kits, no /give, no !build')
    opLevel = lvl
  }
})
const isOp = () => opLevel >= 2
let lastKitTry = 0

async function giveKit () {
  if (!isOp()) {
    log('Can\'t give myself a kit - I\'m not OP')
    bot.chat(`I'm not OP anymore, so I can't give myself gear. ${cfg.owner}: /op ${bot.username}`)
    return
  }
  if (Date.now() - lastKitTry < 20000) return // never spam kits
  lastKitTry = Date.now()
  const n = bot.username
  const v = bot.registry.version
  const ench = (item, list) => {
    if (v['>=']('1.21.5')) return `${item}[enchantments={${list.map(([e, l]) => `${e}:${l}`).join(',')}}]`
    if (v['>=']('1.20.5')) return `${item}[enchantments={levels:{${list.map(([e, l]) => `${e}:${l}`).join(',')}}}]`
    return `${item}{Enchantments:[${list.map(([e, l]) => `{id:"${e}",lvl:${l}}`).join(',')}]}`
  }
  const armor = [['blast_protection', 4], ['unbreaking', 3]]
  const cmds = [
    `/give ${n} ${ench('netherite_helmet', armor)}`,
    `/give ${n} ${ench('netherite_chestplate', armor)}`,
    `/give ${n} ${ench('netherite_leggings', armor)}`,
    `/give ${n} ${ench('netherite_boots', armor)}`,
    `/give ${n} ${ench('netherite_sword', [['sharpness', 5], ['unbreaking', 3]])}`,
    `/give ${n} ${ench('netherite_axe', [['sharpness', 5], ['unbreaking', 3]])}`,
    `/give ${n} ${ench('mace', [['density', 5], ['wind_burst', 3], ['unbreaking', 3]])}`,
    `/give ${n} wind_charge 64`,
    `/give ${n} ${ench('netherite_pickaxe', [['efficiency', 5], ['fortune', 3], ['unbreaking', 3]])}`,
    `/give ${n} cooked_beef 64`,
    `/give ${n} end_crystal 64`,
    `/give ${n} obsidian 64`,
    `/give ${n} enchanted_golden_apple 16`,
    `/give ${n} golden_apple 64`,
    `/give ${n} totem_of_undying 6`,
    // ranged
    `/give ${n} ${ench('bow', [['power', 5], ['punch', 2], ['unbreaking', 3]])}`,
    `/give ${n} ${ench('crossbow', [['quick_charge', 3], ['piercing', 4], ['unbreaking', 3]])}`,
    `/give ${n} ${ench('trident', [['loyalty', 3], ['impaling', 5], ['unbreaking', 3]])}`,
    `/give ${n} arrow 64`,
    `/give ${n} ${ench('netherite_spear', [['sharpness', 5], ['unbreaking', 3]])}`,
    // explosives
    `/give ${n} respawn_anchor 32`,
    `/give ${n} glowstone 64`,
    `/give ${n} red_bed 1`,
    // UHC + pots
    `/give ${n} cobweb 32`,
    `/give ${n} lava_bucket 1`,
    `/give ${n} water_bucket 1`,
    `/give ${n} cobblestone 64`,
    `/give ${n} ${v['>=']('1.20.5') ? 'splash_potion[potion_contents={potion:"minecraft:strong_healing"}]' : 'splash_potion{Potion:"minecraft:strong_healing"}'} 6`
  ]
  if (cfg.guard) {
    // guard kit: only gear for bow / trident / sword, armor looks like a red suit and the helmet is
    // invisible (no asset_id) so the skin's mask shows - it still protects like netherite
    const KEEP = ['netherite_helmet', 'netherite_chestplate', 'netherite_leggings', 'netherite_boots', 'netherite_sword',
      'bow', 'arrow', 'trident', 'netherite_pickaxe', 'cooked_beef', 'enchanted_golden_apple', 'golden_apple',
      'totem_of_undying', 'water_bucket', 'cobblestone', 'splash_potion']
    const look = { helmet: 'equippable={slot:"head"}' }
    for (const [part, slot] of [['chestplate', 'chest'], ['leggings', 'legs'], ['boots', 'feet']]) {
      look[part] = `equippable={slot:"${slot}",asset_id:"minecraft:leather"},dyed_color=${cfg.armorColor}`
    }
    for (let i = cmds.length - 1; i >= 0; i--) {
      const name = (cmds[i].match(/^\/give \S+ ([a-z_]+)/) || [])[1]
      if (!KEEP.includes(name)) { cmds.splice(i, 1); continue }
      const part = name.startsWith('netherite_') && look[name.slice(10)]
      if (part) cmds[i] = cmds[i].replace(/\]$/, `,${part}]`)
    }
  }
  // only give what's missing (picking up its own death drops + a full kit used to overflow the
  // inventory, and the healing potions at the end got lost). Most important things first.
  const worn = [5, 6, 7, 8].map(i => bot.inventory.slots[i]).filter(Boolean).map(i => i.name)
  const parsed = cmds.map(c => {
    const m = c.match(/^\/give \S+ ([a-z_]+)(?:\[.*\]|\{.*\})?(?: (\d+))?$/)
    return { c, name: m ? m[1] : '', n: m && m[2] ? +m[2] : 1 }
  })
  const first = ['totem_of_undying', 'splash_potion', 'enchanted_golden_apple', 'respawn_anchor', 'glowstone', 'end_crystal', 'obsidian']
  const rank = (p) => { const i = first.indexOf(p.name); return i < 0 ? 99 : i }
  parsed.sort((a, b) => rank(a) - rank(b))
  await freeSlots(12).catch(() => {})
  for (const p of parsed) {
    const have = countOf(p.name) + worn.filter(w => w === p.name).length
    if (p.name && have >= Math.ceil(p.n / 2)) continue
    if (bot.inventory.emptySlotCount() === 0 && !hasRoomFor(p.name)) {
      await makeRoom(p.name).catch(() => {})
      await sleep(300)
    }
    bot.chat(p.c)
    await sleep(350)
  }
  await sleep(500)
  bot.armorManager.equipAll()
  ensureTotem()
  log(`Kit check: totems ${countOf('totem_of_undying')}, crystals ${countOf('end_crystal')}, obsidian ${countOf('obsidian')}, ` +
    `heal potions ${countOf('splash_potion')}, gapples ${countOf('golden_apple') + countOf('enchanted_golden_apple')}, ` +
    `anchors ${countOf('respawn_anchor')}, free slots ${bot.inventory.emptySlotCount()}`)
  logArmor()
}

function status () {
  bot.chat(`HP ${Math.round(bot.health)}/20 | totems ${countOf('totem_of_undying')} | crystals ${countOf('end_crystal')} | ` +
    `obsidian ${countOf('obsidian')} | gapples ${countOf('golden_apple') + countOf('enchanted_golden_apple')} | pots ${countOf('splash_potion')} | ` +
    `pops ${totemPops} | style ${settings.style}${mode === 'fight' ? ' (using ' + currentStyle + ')' : ''} | ${mode}${targetName ? ' ' + targetName : ''}`)
}

// ---------------- COMMANDS ----------------
function onCommand (username, message) {
  if (username === bot.username) return
  if (!message.startsWith(cfg.prefix)) return
  if (OWNER_SET && username.toLowerCase() !== cfg.owner.toLowerCase()) return
  const parts = message.slice(cfg.prefix.length).trim().split(/\s+/)
  const [cmd, arg] = parts
  const rest = parts.slice(1).join(' ') // everything after the command (for !build)
  switch ((cmd || '').toLowerCase()) {
    case 'fight': case 'pvp': startFight(arg || nearestEnemyName()); break
    case 'kill': if (arg) startFight(arg); else startKillAll(); break
    case 'doit': startDoit(); break
    case 'protect': case 'guard': startProtect(); break
    case 'drop': bot.chat('Here, take my loot.'); dropLoot(true); break
    case 'style': case 'mode': setStyle(arg); break
    case 'stop': stopAll(); bot.chat('Stopped.'); break
    case 'why': {
      const t = getTarget()
      if (!t) { bot.chat('Not fighting anyone right now.'); break }
      const { scores, why } = autoPick(t)
      const top = Object.entries(scores).filter(([, v]) => v >= 0).sort((a, b) => b[1] - a[1]).slice(0, 3)
      bot.chat(`Using ${currentStyle}. Top picks: ${top.map(([s, v]) => `${s} ${v.toFixed(1)}${why[s] ? ' (' + why[s] + ')' : ''}`).join(' | ')}`)
      break
    }
    case 'build': buildFromText(rest); break
    case 'undo': undoBuild(); break
    case 'bridge': {
      // !bridge [blocks] [north|south|east|west]  (default: 20 blocks the way you're looking)
      const n = Math.min(200, parseInt(parts.find(p => /^\d+$/.test(p)), 10) || 20)
      const named = parts.map(p => p.toLowerCase()).find(p => DIRS[p])
      const owner = ownerEntity()
      const dir = named ? DIRS[named] : facingDir(owner && username.toLowerCase() === cfg.owner.toLowerCase() ? owner : bot.entity)
      fastBridge(n, dir)
      break
    }
    case 'follow': startFollow(username); break
    case 'come': comeTo(username); break
    case 'kit': giveKit(); break
    case 'status': status(); break
    case 'styles': bot.chat(`Styles: ${STYLES.join(', ')}  (type !style for buttons)`); break
    default:
      // !crystal, !mace, !bow, !uhc ... = quick style switch
      if (STYLES.includes((cmd || '').toLowerCase())) setStyle(cmd.toLowerCase())
      break
    case 'help': bot.chat(`${cfg.prefix}build <description> | ${cfg.prefix}undo | ${cfg.prefix}bridge [n] | ${cfg.prefix}style | ${cfg.prefix}styles | ${cfg.prefix}protect | ${cfg.prefix}kill | ${cfg.prefix}doit | ${cfg.prefix}drop | ${cfg.prefix}fight <player or mob> | ${cfg.prefix}fight entities | ${cfg.prefix}stop | ${cfg.prefix}follow | ${cfg.prefix}come | ${cfg.prefix}kit | ${cfg.prefix}status`); break
  }
}
bot.on('chat', onCommand)
bot.on('whisper', onCommand)

// ---------------- EVENTS ----------------
bot.once('spawn', () => {
  const mv = new Movements(bot)
  mv.canDig = false
  mv.allowParkour = true
  // bridge over gaps / pillar up with cheap blocks when chasing or following
  mv.allow1by1towers = true
  mv.scafoldingBlocks = ['cobblestone', 'cobbled_deepslate', 'dirt', 'netherrack', 'stone', 'andesite', 'diorite',
    'granite', 'tuff', 'oak_planks', 'spruce_planks', 'birch_planks', 'blackstone']
    .map(n => bot.registry.blocksByName[n]).filter(Boolean).map(b => b.id)
  bot.pathfinder.setMovements(mv)
  log(`Joined ${cfg.host}:${cfg.port} as ${bot.username} (Minecraft ${bot.version})`)
  if (!OWNER_SET) log('WARNING: owner is not set in config.js - ANYONE can control the bot!')
  setRegistry(bot.registry)
  setTimeout(() => { bot.armorManager.equipAll(); ensureTotem() }, 1000)
  setTimeout(logArmor, 3000)
  if (cfg.guard) setTimeout(() => guardSetup().catch(e => log('guard setup failed: ' + e.message)), 5000)
  setTimeout(() => freeSlots(8).catch(() => {}), 4000) // clear out extra stacks so potions etc. fit
  // missing key gear (e.g. no anchors)? top it up - the kit only gives what's missing
  setTimeout(() => {
    const key = cfg.guard ? ['splash_potion', 'totem_of_undying'] : ['respawn_anchor', 'glowstone', 'splash_potion', 'totem_of_undying']
    if (cfg.autoKitOnRespawn && key.some(n => !has(n))) {
      log('Missing key gear - topping up the kit')
      giveKit().catch(() => {})
    }
  }, 7000)
})

// Squid Game guard look: guard skin (SkinRestorer mod), hidden name tags for guards + ops (vanilla team),
// and swap old plain netherite for the red-suit kit
const GUARD_SKINS = ['circle--24310686', 'triangle--24310683', 'square--24310684']
  .map(s => `https://www.minecraftskins.com/uploads/skins/2026/08/31/squid-game-guard--${s}.png`)
async function guardSetup () {
  if (!isOp()) return
  const n = bot.username
  const skin = GUARD_SKINS[(parseInt(n.replace(/\D/g, '')) || 0) % GUARD_SKINS.length]
  const cmds = [`/skin set web classic "${skin}"`, '/team add guards', '/team modify guards nametagVisibility never', `/team join guards ${n}`]
  let ops = []
  try { ops = JSON.parse(require('fs').readFileSync(cfg.opsFile, 'utf8')).map(o => o.name) } catch (e) {}
  for (const op of new Set(ops)) if (op.replace(/\d+$/, '') !== cfg.username.replace(/\d+$/, '')) cmds.push(`/team join guards ${op}`)
  const chest = bot.inventory.slots[6]
  if (chest && chest.name === 'netherite_chestplate' && !(chest.componentMap && chest.componentMap.has('dyed_color'))) {
    log('Swapping old netherite for the red guard suit')
    for (const slot of ['head', 'chest', 'legs', 'feet']) cmds.push(`/item replace entity ${n} armor.${slot} with air`)
  }
  for (const c of cmds) { bot.chat(c); await sleep(400) }
  if (cmds.some(c => c.includes('with air'))) { lastKitTry = 0; await sleep(1000); await giveKit(); setTimeout(() => bot.armorManager.equipAll(), 2000) }
}

// shows what the crystal math thinks our armor is (Blast Protection matters a LOT)
function logArmor () {
  const a = botArmor(bot)
  const helm = bot.inventory.slots[5]
  let raw = ''
  try { raw = helm ? JSON.stringify(helm.componentMap ? helm.componentMap.get('enchantments') : helm.enchants).slice(0, 200) : 'no helmet' } catch (e) { raw = e.message }
  log(`Armor check: armor ${a.armor}, toughness ${a.toughness}, blast/prot EPF ${a.epf} | helmet enchants: ${JSON.stringify(helm ? enchantList(helm) : [])} raw: ${raw}`)
}

bot.on('physicsTick', () => {
  gameTick++
  if (!bot.entity) return
  ensureTotem() // checked every tick (20x per second)
  if (!maceActive) waterClutchTick() // big fall -> water bucket
  try {
    if (mode === 'fight') fightTick()
    else if (mode === 'doit') doitTick()
    else if (mode === 'protect') protectTick()
    else {
      maybeEatFood() // idle / follow: eat when hungry
      if (mode === 'idle') maybeCollectNeeded()
    }
    if (mode !== 'fight' && mode !== 'bridge' && mode !== 'build') maybeDropLoot() // inventory full -> drop loot
  } catch (e) {
    log('Error:', e.message)
  }
})

bot.on('entitySwingArm', (e) => { lastSwing.set(e.id, Date.now()) })

// Someone hits us while idle -> fight back
bot.on('entityHurt', (e) => {
  if (!cfg.fightBack || mode !== 'idle' || e !== bot.entity) return
  const now = Date.now()
  const attacker = bot.nearestEntity(en => en.type === 'player' && en.username !== bot.username &&
    !(OWNER_SET && en.username === cfg.owner) &&
    now - (lastSwing.get(en.id) || 0) < 600 &&
    en.position.distanceTo(bot.entity.position) < 6)
  if (attacker) return startFight(attacker.username)
  // hurt by a mob (slimes on superflat killed idle bots) -> fight that mob type
  const mob = bot.nearestEntity(en => isThreat(en) && en.position.distanceTo(bot.entity.position) < 5)
  if (mob) startFight(mob.name)
})

bot.on('entityDead', (e) => {
  const isTarget = targetId !== null ? e.id === targetId : (e.type === 'player' && targetName && e.username === targetName)
  if ((mode === 'doit' || mode === 'protect') && isTarget) {
    log(`Killed ${targetName}`)
    targetId = null
    targetName = null
    bot.clearControlStates()
    return
  }
  if (mode === 'fight' && isTarget && huntKind) {
    log(`Killed ${targetName}, next!`)
    if (e.type === 'player') say(pick(LINES.kill))
    return huntNext()
  }
  if (mode === 'fight' && isTarget) {
    log(`Killed ${targetName}!`)
    say(pick(LINES.kill))
    stopAll()
  }
})

// Died? Remember what we were doing, respawn, re-gear, and go right back to it
let resumeAfterDeath = null
bot.on('death', () => {
  log('Bot died.')
  if (mode === 'fight') say(pick(LINES.died))
  if (cfg.resumeAfterDeath && ['fight', 'doit', 'protect'].includes(mode)) {
    // a named player fight resumes; a single mob fight doesn't (that mob is long gone)
    const namedPlayer = mode === 'fight' && !huntKind && targetId === null ? targetName : null
    resumeAfterDeath = { mode, huntKind, targetName: namedPlayer }
  }
  stopAll()
})

bot.on('respawn', () => setTimeout(async () => {
  bot.armorManager.equipAll()
  ensureTotem()
  const r = resumeAfterDeath
  resumeAfterDeath = null
  // lost everything on death? give itself the kit again (it's OP) - also after an idle death
  const geared = findItem(SWORDS) || findItem(AXES) || has('mace')
  if (!geared && cfg.autoKitOnRespawn) {
    log('Lost my gear - getting a new kit')
    await giveKit()
    await sleep(1000)
    bot.armorManager.equipAll()
  }
  if (!r || mode !== 'idle') return
  if (mode !== 'idle') return // you gave it a new command meanwhile
  log(`Respawned - going back to ${r.huntKind ? (r.huntKind === 'everything' ? '!kill' : '!fight entities') : r.mode}`)
  say('Round two.')
  if (r.huntKind === 'everything') startKillAll()
  else if (r.huntKind === 'mobs') { stopAll(); huntKind = 'mobs'; mode = 'fight'; huntNext() }
  else if (r.mode === 'doit') startDoit()
  else if (r.mode === 'protect') startProtect()
  else if (r.targetName && findPlayerKey(r.targetName)) startFight(r.targetName)
}, 1500))
bot.on('kicked', (reason) => log('Kicked:', typeof reason === 'string' ? reason : JSON.stringify(reason)))
bot.on('error', (err) => log('Error:', err.message))
bot.on('end', () => { log('Disconnected.'); process.exit(1) }) // start-bot.bat reconnects
