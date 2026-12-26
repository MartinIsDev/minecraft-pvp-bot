// ============================================================
//  Builder: turns a description like "a 9x7 spruce house with a stone roof"
//  into a list of blocks.
//  Local coordinates: x = left/right (centered), y = up (0 = ground level),
//  z = forward (0 = closest to you)
// ============================================================

const SHAPES = [
  ['castle', ['castle', 'fort', 'fortress']],
  ['house', ['house', 'hut', 'home', 'cabin', 'shack', 'cottage']],
  ['tower', ['tower', 'lighthouse']],
  ['wall', ['wall', 'fence', 'barrier']],
  ['pyramid', ['pyramid']],
  ['dome', ['dome', 'igloo']],
  ['sphere', ['sphere', 'ball', 'orb', 'globe']],
  ['cylinder', ['cylinder', 'tube', 'silo']],
  ['ring', ['ring', 'circle']],
  ['stairs', ['stairs', 'staircase', 'steps', 'stair']],
  ['bridge', ['bridge']],
  ['arch', ['arch', 'gate', 'portal', 'archway']],
  ['pillar', ['pillar', 'column', 'pole', 'post', 'pole']],
  ['platform', ['platform', 'floor', 'base', 'square', 'pad', 'arena']],
  ['cube', ['cube', 'box', 'block', 'room']]
]

const SHAPE_WORDS = new Set(SHAPES.flatMap(s => s[1]))

// words that mean a block
const SYNONYMS = {
  wood: 'oak_planks', wooden: 'oak_planks', oak: 'oak_planks', planks: 'oak_planks', plank: 'oak_planks',
  spruce: 'spruce_planks', birch: 'birch_planks', jungle: 'jungle_planks', acacia: 'acacia_planks',
  dark_oak: 'dark_oak_planks', mangrove: 'mangrove_planks', cherry: 'cherry_planks', bamboo: 'bamboo_planks',
  crimson: 'crimson_planks', warped: 'warped_planks', pale_oak: 'pale_oak_planks',
  cobble: 'cobblestone', brick: 'bricks', stonebrick: 'stone_bricks', 'stone_brick': 'stone_bricks',
  diamond: 'diamond_block', gold: 'gold_block', golden: 'gold_block', iron: 'iron_block', emerald: 'emerald_block',
  netherite: 'netherite_block', copper: 'copper_block', quartz: 'quartz_block', lapis: 'lapis_block',
  redstone: 'redstone_block', coal: 'coal_block', wool: 'white_wool', concrete: 'white_concrete',
  ice: 'packed_ice', snow: 'snow_block', mud: 'mud_bricks', deepslate: 'deepslate_bricks', nether: 'nether_bricks',
  log: 'oak_log', logs: 'oak_log', leaves: 'oak_leaves', glowstone: 'glowstone', lamp: 'sea_lantern',
  slime: 'slime_block', honey: 'honey_block', sand: 'sandstone', stone: 'stone', dirt: 'dirt', glass: 'glass',
  obsidian: 'obsidian', tnt: 'tnt', bedrock: 'bedrock', prismarine: 'prismarine_bricks', purpur: 'purpur_block',
  blackstone: 'polished_blackstone_bricks', amethyst: 'amethyst_block', moss: 'moss_block', clay: 'clay',
  terracotta: 'terracotta', sculk: 'sculk', tuff: 'tuff_bricks', calcite: 'calcite', basalt: 'polished_basalt'
}

const SIZE_WORDS = { tiny: 0.5, small: 0.7, little: 0.7, big: 1.5, large: 1.5, huge: 2, giant: 2.5, massive: 3 }
const MAX = 48 // biggest size in any direction
const MAX_BLOCKS = 40000

function clamp (v, lo = 1, hi = MAX) { return Math.max(lo, Math.min(hi, Math.round(v))) }

// ---------- reading the description ----------
function parse (text, blocksByName) {
  const lower = text.toLowerCase().replace(/[^a-z0-9_ ]+/g, ' ')
  const words = lower.split(/\s+/).filter(Boolean)
  const isBlock = (n) => blocksByName[n] && n !== 'air'

  // shape
  let shape = null
  for (const [s, keys] of SHAPES) {
    if (words.some(w => keys.includes(w) || keys.includes(w.replace(/s$/, '')))) { shape = s; break }
  }

  // materials (with the word position, so "stone roof" can be told apart from "spruce house")
  const mats = []
  for (let i = 0; i < words.length; i++) {
    let found = null
    let used = 1
    for (let n = 3; n >= 1 && !found; n--) {
      if (i + n > words.length) continue
      // "cobblestone wall" = a wall MADE of cobblestone, not the cobblestone_wall block
      if (n > 1 && SHAPE_WORDS.has(words[i + n - 1].replace(/s$/, ''))) continue
      const name = words.slice(i, i + n).join('_')
      const candidates = [name, name.replace(/s$/, ''), SYNONYMS[name], SYNONYMS[name.replace(/s$/, '')]]
      for (const c of candidates) {
        if (c && isBlock(c)) { found = c; used = n; break }
      }
      // "red wool", "blue concrete", "oak log"... already covered by exact names; "red" alone -> skip
    }
    if (found) { mats.push({ name: found, at: i }); i += used - 1 }
  }
  const near = (word) => {
    const wi = words.findIndex(w => w === word || w === word + 's')
    if (wi < 0) return null
    let best = null
    for (const m of mats) if (Math.abs(m.at - wi) <= 3 && (!best || Math.abs(m.at - wi) < Math.abs(best.at - wi))) best = m
    return best
  }
  const roofM = near('roof')
  const floorM = near('floor')
  const windowM = near('window')
  const special = new Set([roofM, floorM, windowM].filter(Boolean))
  const mainM = mats.find(m => !special.has(m)) || null

  // numbers
  const num = (re) => { const m = lower.match(re); return m ? parseInt(m[1], 10) : null }
  const dims = lower.match(/(\d+)\s*(?:x|by)\s*(\d+)(?:\s*(?:x|by)\s*(\d+))?/)
  let w = null; let d = null; let h = null
  if (dims) {
    if (dims[3]) { w = +dims[1]; h = +dims[2]; d = +dims[3] } else { w = +dims[1]; d = +dims[2] }
  }
  h = num(/(\d+)\s*(?:blocks?\s*)?(?:high|tall|height|floors?|stor(?:e)?y)/) ?? num(/(?:height|high|tall)\s*(?:of\s*)?(\d+)/) ?? h
  if (/(\d+)\s*(?:floors?|stor(?:e)?(?:y|ies))/.test(lower)) h = num(/(\d+)\s*(?:floors?|stor)/) * 4
  const len = num(/(\d+)\s*(?:blocks?\s*)?(?:long|length)/) ?? num(/length\s*(?:of\s*)?(\d+)/)
  const wide = num(/(\d+)\s*(?:blocks?\s*)?(?:wide|width)/)
  const diameter = num(/diameter\s*(?:of\s*)?(\d+)/) ?? num(/(\d+)\s*(?:blocks?\s*)?diameter/)
  const r = num(/radius\s*(?:of\s*)?(\d+)/) ?? num(/(\d+)\s*(?:blocks?\s*)?radius/) ?? (diameter ? diameter / 2 : null)
  const size = num(/size\s*(?:of\s*)?(\d+)/) ?? num(/(\d+)\s*(?:blocks?\s*)?(?:big|wide|across)/)
  const lone = (!dims && h === null && len === null && r === null && size === null) ? num(/(\d+)/) : null
  let mult = 1
  for (const [k, v] of Object.entries(SIZE_WORDS)) if (words.includes(k)) mult = v

  return {
    shape,
    main: mainM ? mainM.name : null,
    roof: roofM ? roofM.name : null,
    floor: floorM ? floorM.name : null,
    window: windowM ? windowM.name : null,
    w: w ?? wide, d, h, len, r, size: size ?? lone, mult,
    hollow: /\bhollow\b|\bempty\b|\broom\b/.test(lower),
    solid: /\bsolid\b|\bfilled\b|\bfull\b/.test(lower),
    flat: /\bflat\b/.test(lower)
  }
}

// ---------- shapes ----------
function generate (spec) {
  const out = new Map() // "x,y,z" -> block (later entries win)
  const set = (x, y, z, name) => out.set(`${x},${y},${z}`, name)
  const m = spec.main || 'stone'
  const S = (v, def) => clamp((v ?? def) * (v == null ? spec.mult : 1))
  const box = (x0, y0, z0, x1, y1, z1, name, hollow = false) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const edge = x === x0 || x === x1 || y === y0 || y === y1 || z === z0 || z === z1
      if (!hollow || edge) set(x, y, z, name)
      else set(x, y, z, 'air')
    }
  }
  const circleAt = (cx, cz, r, y, name, ring) => {
    for (let x = -r - 1; x <= r + 1; x++) for (let z = -r - 1; z <= r + 1; z++) {
      const dd = Math.hypot(x, z)
      if (ring ? (dd <= r + 0.5 && dd > r - 0.5) : dd <= r + 0.5) set(cx + x, y, cz + z, name)
    }
  }
  const half = (n) => Math.floor(n / 2)

  switch (spec.shape) {
    case 'house': {
      const w = S(spec.w ?? spec.size, 7); const d = S(spec.d ?? spec.size ?? spec.w, 7); const h = S(spec.h, 4)
      const x0 = -half(w); const x1 = x0 + w - 1
      const floor = spec.floor || (m.includes('planks') ? m : 'oak_planks')
      const roof = spec.roof || (m.includes('planks') ? 'dark_oak_planks' : 'spruce_planks')
      const win = spec.window || 'glass'
      box(x0, -1, 0, x1, -1, d - 1, floor) // floor
      box(x0, 0, 0, x1, h - 1, d - 1, m, true) // walls (inside cleared)
      for (let x = x0; x <= x1; x++) for (let z = 0; z < d; z++) set(x, 0 - 1, z, floor)
      // corners in logs if it's a wooden house
      if (m.endsWith('_planks')) {
        const log = m.replace('_planks', '_log')
        for (const [cx, cz] of [[x0, 0], [x1, 0], [x0, d - 1], [x1, d - 1]]) for (let y = 0; y < h; y++) set(cx, y, cz, log)
      }
      // door (front middle) and windows
      set(0, 0, 0, 'air'); set(0, 1, 0, 'air')
      if (h >= 3) {
        for (const z of [half(d)]) { set(x0, 1, z, win); set(x1, 1, z, win) }
        set(0, 1, d - 1, win)
        if (w >= 7) { set(x0 + 2, 1, 0, win); set(x1 - 2, 1, 0, win) }
      }
      // roof: stepped, with a 1-block overhang
      if (spec.flat) box(x0, h, 0, x1, h, d - 1, roof)
      else {
        for (let k = 0; ; k++) {
          const a0 = x0 - 1 + k; const a1 = x1 + 1 - k
          if (a0 > a1) break
          box(a0, h + k, -1, a1, h + k, d, roof)
          if (k > 0) box(a0 + 1, h + k - 1, 0, a1 - 1, h + k - 1, d - 1, roof === 'glass' ? roof : 'air') // hollow attic
        }
      }
      break
    }
    case 'tower': {
      const r = S(spec.r ?? (spec.size ? spec.size / 2 : null), 3); const h = S(spec.h, 12)
      const cz = r + 1
      circleAt(0, cz, r, -1, spec.floor || m, false)
      for (let y = 0; y < h; y++) {
        circleAt(0, cz, r, y, m, true)
        for (let x = -r + 1; x <= r - 1; x++) for (let z = -r + 1; z <= r - 1; z++) if (Math.hypot(x, z) <= r - 0.5) set(x, y, cz + z, 'air')
      }
      circleAt(0, cz, r, h, spec.roof || m, false) // top floor
      for (let x = -r - 1; x <= r + 1; x++) for (let z = -r - 1; z <= r + 1; z++) { // battlements
        const dd = Math.hypot(x, z)
        if (dd <= r + 0.5 && dd > r - 0.5 && (x + z) % 2 === 0) set(x, h + 1, cz + z, m)
      }
      set(0, 0, cz - r, 'air'); set(0, 1, cz - r, 'air') // door
      for (let y = 3; y < h - 1; y += 4) { set(r, y, cz, spec.window || 'glass'); set(-r, y, cz, spec.window || 'glass') }
      break
    }
    case 'castle': {
      const s = S(spec.w ?? spec.size, 17); const h = S(spec.h, 6); const tr = 2
      const a0 = -half(s); const a1 = a0 + s - 1
      for (let y = 0; y < h; y++) { // outer walls
        for (let x = a0; x <= a1; x++) { set(x, y, 0, m); set(x, y, s - 1, m) }
        for (let z = 0; z < s; z++) { set(a0, y, z, m); set(a1, y, z, m) }
      }
      for (let x = a0; x <= a1; x += 2) { set(x, h, 0, m); set(x, h, s - 1, m) } // battlements
      for (let z = 0; z < s; z += 2) { set(a0, h, z, m); set(a1, h, z, m) }
      for (let x = -1; x <= 1; x++) for (let y = 0; y < 3; y++) set(x, y, 0, 'air') // gate
      for (const [cx, cz] of [[a0, 0], [a1, 0], [a0, s - 1], [a1, s - 1]]) { // corner towers
        for (let y = 0; y < h + 4; y++) circleAt(cx, cz, tr, y, m, true)
        circleAt(cx, cz, tr, h + 4, m, false)
        for (let x = -tr; x <= tr; x += 2) set(cx + x, h + 5, cz - tr, m)
      }
      break
    }
    case 'wall': {
      const L = S(spec.len ?? spec.w ?? spec.size, 12); const h = S(spec.h, 4); const th = spec.solid ? 2 : 1
      const x0 = -half(L)
      box(x0, 0, 0, x0 + L - 1, h - 1, th - 1, m)
      for (let x = x0; x < x0 + L; x += 2) set(x, h, 0, m) // battlements
      break
    }
    case 'pyramid': {
      const b = S(spec.w ?? spec.size, 11)
      for (let k = 0; b - 2 * k > 0; k++) {
        const x0 = -half(b) + k; const x1 = x0 + b - 2 * k - 1
        box(x0, k, k, x1, k, k + b - 2 * k - 1, m, false)
        if (spec.hollow && b - 2 * k > 2) box(x0 + 1, k, k + 1, x1 - 1, k, k + b - 2 * k - 2, 'air')
      }
      break
    }
    case 'sphere': case 'dome': {
      const r = S(spec.r ?? (spec.size ? spec.size / 2 : null), spec.shape === 'dome' ? 6 : 5)
      const cy = spec.shape === 'dome' ? 0 : r; const cz = r + 1
      const hollow = spec.shape === 'dome' ? !spec.solid : spec.hollow
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (let z = -r; z <= r; z++) {
        if (cy + y < 0) continue
        const dd = Math.hypot(x, y, z)
        if (dd > r + 0.5) continue
        if (hollow && dd < r - 0.5) set(x, cy + y, cz + z, 'air')
        else set(x, cy + y, cz + z, m)
      }
      if (spec.shape === 'dome') { set(0, 0, cz - r, 'air'); set(0, 1, cz - r, 'air') } // door
      break
    }
    case 'cylinder': {
      const r = S(spec.r ?? (spec.size ? spec.size / 2 : null), 4); const h = S(spec.h, 6); const cz = r + 1
      for (let y = 0; y < h; y++) circleAt(0, cz, r, y, m, !spec.solid)
      break
    }
    case 'ring': {
      const r = S(spec.r ?? (spec.size ? spec.size / 2 : null), 6)
      circleAt(0, r + 1, r, 0, m, true)
      break
    }
    case 'stairs': {
      const h = S(spec.h ?? spec.size, 8); const w = S(spec.w, 3)
      for (let i = 0; i < h; i++) box(-half(w), 0, i, -half(w) + w - 1, i, i, m)
      break
    }
    case 'bridge': {
      const L = S(spec.len ?? spec.size, 20); const w = S(spec.w, 3)
      const x0 = -half(w); const x1 = x0 + w - 1
      box(x0, -1, 0, x1, -1, L - 1, m)
      for (let z = 0; z < L; z++) { set(x0 - 1, 0, z, m); set(x1 + 1, 0, z, m); set(x0 - 1, -1, z, m); set(x1 + 1, -1, z, m) }
      break
    }
    case 'arch': {
      const w = S(spec.w ?? spec.size, 7); const h = S(spec.h, 6)
      const x0 = -half(w); const x1 = x0 + w - 1
      for (let y = 0; y < h; y++) { set(x0, y, 0, m); set(x1, y, 0, m) }
      const rr = (x1 - x0) / 2
      for (let x = x0; x <= x1; x++) { // round top
        const dx = x - (x0 + x1) / 2
        const top = h - 1 + Math.round(Math.sqrt(Math.max(0, rr * rr - dx * dx)) * 0.6)
        set(x, top, 0, m); set(x, top + 1, 0, m)
      }
      break
    }
    case 'pillar': {
      const h = S(spec.h ?? spec.size, 8); const t = spec.solid || spec.mult > 1 ? 2 : 1
      box(0, 0, 0, t - 1, h - 1, t - 1, m)
      break
    }
    case 'platform': {
      const w = S(spec.w ?? spec.size, 9); const d = S(spec.d ?? spec.size ?? spec.w, 9)
      box(-half(w), 0, 0, -half(w) + w - 1, 0, d - 1, m)
      break
    }
    case 'cube': {
      const s = spec.size ?? 5
      const w = S(spec.w ?? s, 5); const h = S(spec.h ?? s, 5); const d = S(spec.d ?? s, 5)
      box(-half(w), 0, 0, -half(w) + w - 1, h - 1, d - 1, m, spec.hollow)
      break
    }
    default:
      return null
  }
  if (out.size > MAX_BLOCKS) throw new Error(`that's ${out.size} blocks - too big (max ${MAX_BLOCKS})`)
  return [...out].map(([k, name]) => { const [x, y, z] = k.split(',').map(Number); return { x, y, z, name } })
}

module.exports = { parse, generate, SHAPE_NAMES: SHAPES.map(s => s[0]) }
