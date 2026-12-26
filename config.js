// ============================================================
//  Bot settings - change these to match your server
// ============================================================
const cfg = {
  // --- Server connection ---
  host: 'localhost',        // the server runs on this PC, so connect directly (no lag)
                            // from another PC use the server's address
  port: +process.env.BOT_PORT || 25565,              // server port
  version: '26.1',          // server is 26.3; ViaFabric + ViaBackwards on the server translate

  // --- Bot account ---
  username: process.env.BOT_NAME || 'PvPBot',  // bot's name in game
  auth: 'offline',          // 'offline' if server has online-mode=false
                            // 'microsoft' to log in with a real 2nd Minecraft account

  // --- Who can give the bot commands ---
  owner: 'PUT_YOUR_MINECRAFT_NAME_HERE', // only this player can control the bot (until it's set, anyone can)
  prefix: '!',              // commands look like:  !fight Steve

  // --- Fighting style ---
  style: 'auto',            // 'auto' = bot picks, or 'crystal' / 'mace' / 'sword'
                            // (change it in game with !style - that choice is saved in settings.json)
  useCrystals: true,        // place + blow up end crystals
  crits: true,              // jump-crit sword hits
  strafe: true,             // circle-strafe around the target
  fightBack: true,          // auto-fight anyone who hits the bot while it's idle
  trashTalk: true,          // say things in chat

  // --- Timing (lower = faster/sweatier) ---
  crystalDelayMs: 100,      // time between crystal placements (after a crystal breaks it places the next one instantly)
  crystalBreakDelayMs: 25,  // time between crystal hits

  // --- Distances (blocks) ---
  placeReach: 4.5,          // how far the bot can place blocks/crystals
  attackReach: 4.0,         // how far the bot can hit crystals
  meleeRange: 3.2,          // how far the bot can sword a player
  crystalDistance: 3.0,     // how far it tries to stay while crystalling
  meleeDistance: 2.4,       // how close it gets when only using a sword
  chaseDistance: 6,         // further than this = use pathfinding to chase

  // --- Smart crystal math (real Minecraft explosion damage, in half-hearts) ---
  minCrystalDamage: 3,      // don't waste a crystal that does less than this to the target
  maxSelfDamage: 8,         // never use a crystal that would do more than this to the bot
  selfDamageWeight: 1.0,    // how much the bot cares about hurting itself vs the target
  selfSafety: true,         // never pop its own totem with its own crystal
  predictTicks: 3,          // aim crystals where the target will be in this many ticks

  // --- Searching ---
  searchTimeMs: 90000,      // after losing a player, search this long before giving up (90 s)
  searchMaxRadius: 48,      // how far from the last-seen spot it searches

  // --- Survival ---
  retreatHealth: 6,         // with no totems left, run away and heal at or below this health
                            // (only if it has gapples / food / pots - otherwise it fights to the end)
  resumeAfterDeath: true,   // after dying, respawn and go back to what it was doing
  autoKitOnRespawn: true,   // lost its gear when it died? run !kit on itself (needs OP)

  // --- Mace PvP ---
  useMace: true,            // launch up with a wind charge and smash down with the mace
  maceCooldownMs: 1200,     // time between mace launches

  // --- Inventory ---
  minFreeSlots: 4,          // drop loot when fewer free slots than this are left
  keepTotems: 5,           // when it needs space for obsidian/crystals/etc, extra totems above this get dropped
  // things it picks up from the ground when it's low on them (name: how many it wants)
  needs: {
    obsidian: 64,
    end_crystal: 64,
    wind_charge: 64,
    golden_apple: 32,
    enchanted_golden_apple: 16,
    totem_of_undying: 5,
    ender_pearl: 16,
    arrow: 64,
    respawn_anchor: 32,
    glowstone: 64,
    trident: 1,
    cobweb: 32
  },

  // --- Building in fights ---
  fightBuilding: true,      // trap enemies in blocks, pillar up for mace smashes, retreat walls
  waterClutch: true,        // place water before hitting the ground after a big fall

  // --- Building ---
  buildDelayMs: 120,        // time between build steps (lower = builds faster)

  // --- Healing ---
  gappleAtHealth: 12,       // eat a golden apple at or below this health
  gappleCooldownMs: 4000
}

// Private settings (owner name, server address) live in config.local.js, which is not uploaded
if (require('fs').existsSync(require('path').join(__dirname, 'config.local.js'))) {
  Object.assign(cfg, require('./config.local.js'))
}

// Squid Game guard bots (set BOT_STYLES to turn this on): only these styles,
// no crystals/mace, red armor, guard skin, hidden name tags
if (process.env.BOT_STYLES) {
  cfg.styles = process.env.BOT_STYLES.split(',')
  cfg.style = 'auto'
  cfg.useCrystals = false
  cfg.useMace = false
  cfg.guard = true
  cfg.armorColor = 0xDC143C // red
  cfg.opsFile = process.env.BOT_OPS_FILE // these players get hidden name tags too
  const keep = ['golden_apple', 'enchanted_golden_apple', 'totem_of_undying', 'arrow', 'trident']
  cfg.needs = Object.fromEntries(Object.entries(cfg.needs).filter(([k]) => keep.includes(k)))
}

module.exports = cfg
