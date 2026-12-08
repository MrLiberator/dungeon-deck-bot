# 🃏 Dungeon Deck — Telegram Card Game Bot

A single-player, turn-based solitaire card dungeon crawler playable directly in Telegram. Built with **Telegraf v4** + **TypeScript**, deployed on **Fly.io**.

<!-- TODO: bot link (@username) and a short gameplay video/GIF -->

## Highlights

- **In-app payments with Telegram Stars (XTR).** The bot sends an invoice for the smallest pack needed. Once payment goes through, the paid feature runs on its own.
- **Move solver.** It scores every possible move and powers the paid "Hint" and "Auto-play" features. Auto-play is turned off in daily mode so the leaderboard stays fair.
- **Three game modes:**
  - Normal;
  - Daily: a fixed seed and a shared leaderboard;
  - Abyss: an endless deck.
- **Progression:**
  - player profiles with a rank and a playstyle classification;
  - a weekly reward strip and an ability shop;
  - global, daily and per-chat leaderboards.
- **Works in group chats:**
  - each player gets their own session in the group;
  - only the owner of a game can press its buttons;
  - the game lives in one pinned message, edited in place so the chat doesn't fill up;
  - an AFK timeout ends idle runs.
- **Two languages:** Ukrainian and English.
- **Size:** ~6,400 lines of TypeScript, ESLint, a Docker image, and a persistent volume on Fly.io for player data.

---

## Stack

| Layer | Tech |
|---|---|
| Runtime | Node.js 24 (ESM) |
| Bot framework | Telegraf v4 |
| Language | TypeScript 5 |
| Persistence | JSON files on Fly.io persistent volume |
| Deployment | Fly.io (Docker, Frankfurt) |
| Payments | Telegram Stars (XTR) |

---

## Local setup

```bash
# 1. Install dependencies
npm install

# 2. Create .env from template
copy .env.example .env   # Windows
cp  .env.example .env    # Mac/Linux

# 3. Add your token to .env
# BOT_TOKEN=your_token_from_BotFather

# 4. Start in dev mode (hot reload)
npm run dev
```

---

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start with hot reload via tsx |
| `npm run build` | Compile TypeScript → `dist/` |
| `npm run serve` | Run compiled `dist/bot.js` (production) |
| `npm run lint` | ESLint check |

---

## Deploy to Fly.io

```bash
# Install flyctl (Windows)
winget install Fly.io.flyctl
# or: https://fly.io/docs/hands-on/install-flyctl/

flyctl auth login
flyctl launch          # first time: creates app + Dockerfile + fly.toml
flyctl secrets set BOT_TOKEN=your_token_here
flyctl secrets set ADMIN_LOG_CHAT_ID=-your_group_id   # optional
flyctl deploy
```

**fly.toml** key settings:
```toml
[processes]
  app = "node dist/bot.js"   # runs the compiled build

[[mounts]]
  source = "bot_data"
  destination = "/app/data"  # persistent volume for player saves
```

The persistent volume (`bot_data`, 1 GB) keeps all JSON data files alive across deploys.

To redeploy after code changes:
```bash
flyctl deploy
```

---

## Bot commands

| Command | Description |
|---|---|
| `/start` | Main menu + weekly reward claim |
| `/help` | Full help with mechanics |
| `/new` | Start a standard run |
| `/state` | Show current run state |
| `/profile` `/myprofile` | Character card with rank, playstyle, stats |
| `/leaders` | Global gold leaderboard |
| `/daily` | Daily challenge leaderboard |
| `/dailychallenge` | Start today's fixed-seed daily run |
| `/top` | Your profile or chat leaderboard |
| `/lang` | Language picker (UA / EN) |
| `/uk` `/ua` `/ukr` | Quick switch to Ukrainian |
| `/eng` | Quick switch to English |

---

## Game modes

| Mode | Description |
|---|---|
| ⚔️ Normal | Classic run — clear the deck, survive |
| 📅 Daily | Fixed seed + scenario, shared leaderboard, scored by `gold + HP × 2` |
| 🌀 Abyss | Infinite deck — deck reshuffles each cycle, survive as long as possible |

---

## Gameplay

- The table shows **4 cards**. Click a card → choose an action (attack, equip, sell, store, drink, take…).
- A round ends when **1 card remains** — it stays; the deck draws back up to 4.
- **Weapons** must be equipped to attack. Attacking degrades weapon durability.
- **Shields** absorb part of incoming monster damage.
- **Potions & Gold** require a **free hand** (no weapon OR no shield held).
- **Inventory** has 3 slots — if full, storing a new card requires choosing a slot to replace.
- **⚡ Flush** (−4 HP): discard all table cards to the bottom of the deck and draw fresh ones. Useful when only monsters are showing and you have no weapon.

---

## Shop (gold-based abilities)

Bought with in-game gold, equipped before a run (max 3 active):

| Ability | Effect |
|---|---|
| 👁 Погляд / Peek | Reveals next 2 deck cards once per run |
| 💸 Жадібність / Greed | Gold ×2, but +2 damage from every monster |
| ⚔️ Удар щитом / Shield Bash | Use shield as a one-time attack; destroys shield |
| 🔀 Обмін / Swap | Swap a table card with the top of the deck once |
| 🔄 Перебір / Redraw | Flush all table cards at no HP cost once |
| 🏦 Страховка / Insurance | On death: keep 50% gold instead of 25% |

---

## Premium features (Telegram Stars ⭐)

Stars are purchased via Telegram's built-in payment system. Leftover stars are saved to your account for future runs.

| Feature | Cost | Limit |
|---|---|---|
| 💡 Підказка / Hint | 5 ⭐ | 3 per run |
| 🤖 Дограй / Auto-play | 15 ⭐ (20 ⭐ daily) | 1 per run |

**Hint** — analyses all possible moves, scores them by `gold × 2 + hp × 1.5`, shows the best card + action + reason.

**Auto-play** — runs the optimal-move loop on your current game state to completion, then shows a step log and final result. Disabled in daily mode to protect the leaderboard.

**Payment flow** — clicking a feature button when you have enough stars executes it instantly. If not, a Telegram Stars invoice is sent for the minimum pack needed. After payment the feature fires automatically — no extra taps.

> Stars revenue goes to the bot owner via Telegram Fragment. Stars cannot be refunded to users.

---

## Profile system

- **Rank** — based on best run gold: Новачок → Шукач → Виживший → Мисливець → Герой → Легенда
- **Playstyle** — classified from lifetime combat stats: Танк / Дамагер / Економіст / Збалансований
- **Weekly reward strip** — claim a daily reward each day Mon–Sun (gold or ability unlock)

---

## Group chat

- Games play directly in group chats (no forced private redirect)
- Each user has their own independent session
- **Group gold bonus**: +1% per unique player in the chat, +5% per other chat you've played in

### Group message behavior
- When a **new round** starts (4 fresh cards dealt), the bot sends a **new pinned message** and **deletes the previous one**. The game always stays at the bottom of the chat and is pinned for easy access.
- Within the same round (picking cards, viewing inventory, etc.), the bot **edits** the pinned message in place — no spam.
- The bot must have **Admin + Pin Messages** permission in the group for pinning to work (edit still works without it).

### Owner protection
- Only the player who entered the dungeon can interact with their game buttons.
- If someone else tries to press your game buttons, they see: **"🚫 [Name] — Не Тицяй!"** (Hands Off!)

### AFK timeout
- If **no action is taken for 10 minutes**, the dungeon darkness consumes the player:
  - The run ends immediately.
  - **5% of the player's total accumulated gold** is deducted as a penalty (minimum 1 gold).
  - The run's in-progress gold is lost (not added to the account).
  - A 🌑 darkness message is sent to the group (or private chat).
- The timer resets on every action — so partial activity keeps you alive.

---

## Data files (Fly.io volume at `/app/data`)

| File | Contents |
|---|---|
| `users.json` | Player profiles, gold, stars, abilities, stats |
| `runs.json` | Run history |
| `chats.json` | Group leaderboards |
| `daily.json` | Today's daily seed + leaderboard |
| `duels.json` | Duel records |
| `gamelogs.json` | Detailed game event log |

---

## Bot avatar

Telegram bots can't set an avatar via code. To set yours:

1. Open `@BotFather`
2. `/setuserpic` → choose your bot → upload your image

---

## Author

Denys Sydoruk, Computer Science student at the University of Opole. GitHub: [MrLiberator](https://github.com/MrLiberator)
