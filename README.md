# Minecraft PvP bot

A bot that joins **your own** Minecraft Java server and crystal PvPs. It plays aggressively.

## What it does
- **Auto totem.** It checks the off-hand 20 times a second. When a totem pops, it puts a new one in right away.
- **Crystal PvP.** It places obsidian next to the target, puts an end crystal on it and hits the crystal the moment it appears.
- **Melee.** It jumps for critical hits, W-taps for extra knockback and strafes in circles. If the target has a shield, it switches to an axe.
- **Healing.** It eats golden apples when its health is low.
- **Fights back.** If someone hits it while it's idle, it fights them.
- **Talks trash in chat.** You can turn this off in `config.js`.

## Setup (one time)
1. Open `config.js` in Notepad and set:
   - `host` and `port`: your server's address.
   - `owner`: **your** Minecraft name. Only you can control the bot.
2. The bot needs to log in. Pick one:
   - **Easiest:** in your server's `server.properties`, set `online-mode=false` and restart the server. Keep `auth: 'offline'`.
     (Only do this on a private server. Anyone could join with any name.)
   - **Or:** buy a second Minecraft account for the bot and set `auth: 'microsoft'`. The first time it starts, it shows a code to sign in with.
3. Double-click **`start-bot.bat`**. It installs everything the first time.

> Realms won't work. It must be a server you run, such as a PC server, Aternos or another host.

## Give it gear
The bot needs gear to fight. Pick one:
- Make the bot OP (`/op PvPBot`) and type `!kit` in chat. It gives itself netherite with Blast Protection IV, crystals, obsidian, gapples and 12 totems.
- Or give it the items yourself. **Blast Protection armor is important.** Without it, the bot hurts itself badly with its own crystals.

## Commands (type in chat)
| Command | What it does |
|---|---|
| `!style` | Shows clickable buttons in chat: AUTO / CRYSTAL / MACE / SWORD. Click one, then press Enter |
| `!crystal` `!anchor` `!bed` `!mace` `!sword` `!axe` `!spear` `!bow` `!crossbow` `!trident` `!uhc` `!pot` `!auto` | Quick way to set the fighting style. AUTO means the bot picks |
| `!styles` | Lists all styles |
| `!why` | During a fight: which style it's using and its top 3 choices, with reasons |
| `!build <description>` | Builds it in front of you, e.g. `!build a spruce house 9x7 with a stone brick roof`. Shapes: house, castle, tower, wall, pyramid, dome, sphere, cylinder, ring, stairs, bridge, arch, pillar, platform, cube |
| `!undo` | Removes the last build |
| `!bridge [blocks] [direction]` | Fast-bridges, e.g. `!bridge 30` (the way you're looking) or `!bridge 20 north` |
| `!protect` | Bodyguard: stays next to you, kills mobs that come near you and anyone who hits you |
| `!kill` | Attack every player and mob it can see (never you). Doesn't stop on its own |
| `!doit` | Works on its own: kills hostile mobs, follows you, mines ores near you, eats |
| `!drop` | Throws all its loot to you |
| `!fight entities` | Kill every mob nearby (skips pets, villagers and golems) |
| `!fight zombie` | Fight the closest zombie (any mob name works) |
| `!fight Steve` | Fight Steve |
| `!fight` | Fight the closest player (never you) |
| `!stop` | Stop fighting or following |
| `!follow` | Follow you |
| `!come` | Walk to you |
| `!kit` | Give itself full gear (needs OP) |
| `!status` | Show health, totems, crystals and so on |
| `!help` | List the commands |

## Tuning
Everything is in `config.js`. You can make it faster (`crystalDelayMs`), turn off crystals or crits, or change when it eats.
