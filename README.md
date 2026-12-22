# 1.21.8-to-C0.30

**Minecraft Java 1.21.8 → Classic c0.30 bridge**, written in **Node.js**.
Play on a Paper 1.21.8 server using **ClassiCube**.

## Latest update

- Signs can be read (right-click)
- Doors, trapdoors and fence gates can be opened and closed
- Blocks can be broken
- Inventory items are available in the block menu (`B`)
- Dropped items are visible
- Ladders work
- Fixed block mapping errors
- Fixed the trapped (redstone) chest showing as stone

## Features

**World**
- Converts Minecraft block states to ClassiCube blocks (custom blocks from a `.cw` file)
- Vines, lily pads and ladders have their own shapes
- The world window follows the player, without a loading screen on supporting clients

**Gameplay**
- Breaking and placing blocks
- Hotbar and inventory sync
- Attacking mobs with left click, optional auto-defense
- Other players, supported mobs and dropped items
- Knockback and particles

**Interface**
- Two-way chat, Cyrillic shown as Latin transliteration
- HP and food bar, scoreboard sidebar, boss bar, titles, TAB list
- Day/night sky, Nether and End colors, rain

**Server**
- ClassiCube server list heartbeat and MPPass verification
- Optional bridge password
- Built-in texture pack hosting

Many features depend on CPE extensions, so an up-to-date ClassiCube client is recommended.

### Original c0.28–c0.30 clients (no CPE)

Protocol 7 clients without CPE can join. They see only the 50 original blocks (IDs 0–49), so other blocks are replaced with the closest match. There is no hotbar sync, inventory menu, opening doors, attacking, mobs or HUD. You can place only blocks that are in your server hotbar.

If the client is kicked with `Invalid Mppass`, set `MPPASS_VERIFY=0` (this disables nickname verification).

### Limitations

- No chests or other containers, crafting, armor or off-hand slots
- Iron doors need redstone
- Items that are not blocks are shown as glass in the hotbar
- Mobs without a matching ClassiCube model are not shown

## Requirements

- Node.js
- A Paper 1.21.8 server with `online-mode=false`
- ClassiCube
- A `.cw` file (block definitions) and `default.zip` (texture pack) in the project root
- `src/terrain.png` (color matching)

## Installation

```bash
git clone https://github.com/yzproject092-eng/1.21.8-to-C0.30
cd 1.21.8-to-C0.30
npm install
```

## Running

Windows (CMD):

```cmd
set MC_HOST=127.0.0.1
set MC_PORT=25565
set LISTEN_PORT=25566
set BRIDGE_PASSWORD=change-me
node bridge.js
```

Linux:

```bash
export MC_HOST=127.0.0.1
export MC_PORT=25565
export LISTEN_PORT=25566
export BRIDGE_PASSWORD=change-me
node bridge.js
```

Then connect with ClassiCube to the bridge address and `LISTEN_PORT`. Put the password in the **Mppass** field.

> **Security:** without `BRIDGE_PASSWORD`, anyone can join under any nickname, including an operator's. The server is also listed publicly by default. Set a password, or set `HEARTBEAT=0` and restrict access with a firewall. Do not expose the offline-mode Paper port to the internet.

## Variables

### Connection

| Variable | Default | Description |
|---|---|---|
| `MC_HOST` | `127.0.0.1` | Paper server address |
| `MC_PORT` | `25565` | Paper server port |
| `MC_VERSION` | `1.21.8` | Minecraft version |
| `LISTEN_HOST` | `0.0.0.0` | Bridge listen address (IPv4) |
| `LISTEN_PORT` | `25566` | Bridge port for ClassiCube |
| `BRIDGE_PASSWORD` | empty | Password; leave unset to disable |
| `MPPASS_VERIFY` | `1` | `0` disables MPPass verification |
| `MPPASS_SALT` | random | Salt shared with classicube.net |

### Server list

| Variable | Default | Description |
|---|---|---|
| `HEARTBEAT` | `1` | `0` disables publishing |
| `HEARTBEAT_PUBLIC` | `1` | `0` hides the server from the public list |
| `HEARTBEAT_URL` | classicube.net | Heartbeat endpoint |
| `HEARTBEAT_PORT` | `LISTEN_PORT` | External port, if forwarded |
| `HEARTBEAT_INTERVAL` | `45` | Seconds, minimum 10 |
| `SERVER_NAME` | `1.21.8 in c0.30` | Server name |
| `MOTD` | `Paper 1.21.8 -> Classic c0.30` | Message of the day |
| `SOFTWARE` | `Paper` | Software column in the list |
| `MAX_PLAYERS` | `20` | Player limit reported to the list (not enforced) |

### Gameplay

| Variable | Default | Description |
|---|---|---|
| `AUTO_DEFEND` | `1` | `0` disables auto-attack on hostile mobs |
| `AUTO_ATTACK_RANGE` | `4` | Auto-attack radius in blocks |
| `SHOW_TAB` | `1` | `0` disables the player list |
| `RU_DEFAULT` | empty | Any value enables Russian translit input |
| `HACK_FLY` | `0` | `1` allows flying |
| `HACK_NOCLIP` | `0` | `1` allows noclip |
| `HACK_SPEED` | `0` | `1` allows speed hacks |
| `HACK_RESPAWN` | `1` | `0` forbids the respawn key |
| `HACK_THIRD_PERSON` | `1` | `0` forbids third person |
| `JUMP_HEIGHT` | `1.25` | Jump height in blocks |

### Textures and blocks

| Variable | Default | Description |
|---|---|---|
| `HTTP_PORT` | `8080` | Port serving `default.zip` |
| `TEXTURE_URL` | auto | Public texture pack URL (max 128 characters) |
| `TEXTURE_FILE` | `default.zip` | Texture pack file |
| `BLOCKDEFS` | first `.cw` | Block definitions file |
| `TERRAIN` | `src/terrain.png` | Atlas used for color matching |
| `STAIRS` | full block | `slab` draws stairs as slabs |
| `MAP_REPORT` | empty | Any value writes `blockmap-report.txt` |

Manual block replacements go in `src/blocklist.txt`, one per line: `name = id` or `name[facing=north] = id`.

## Chat commands

| Command | Action |
|---|---|
| `!ru` / `!en` | Russian translit input on/off |
| `!status` | Show HP and food |
| `!slot` | Show the current slot |
| `!1` … `!9` | Select a hotbar slot |
| `!help` | Command list |

## Screenshots (server yzproject.ddns.net)
<img width="841" height="472" alt="image" src="https://github.com/user-attachments/assets/734c83ef-c54c-43f9-a5df-202770a3823d" />
<img width="848" height="478" alt="image" src="https://github.com/user-attachments/assets/fbe4185d-5f10-4ef6-87af-0509d26e5c98" />





