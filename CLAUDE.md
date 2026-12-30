# Cube Worlds (v3)

Telegram Mini App on TON. **v3 = mint-pass-first**: users forge a pixel-art NFT pass from their avatar; the game behind the pass is "coming soon". Grammy bot + Fastify API + **React** frontend + MongoDB/Typegoose. Existing NFT collection: https://getgems.io/cubeworlds (config `COLLECTION_ADDRESS`).

$CUBE is **DB-only** (`User.votes` + append-only `Balance` ledger are canonical; no on-chain jetton). The v2 game sprawl (castle, heroes, equipment, quests, boss, arena/raids, expeditions, energy/worlds, tournaments, season pass, rewarded ads, xRocket USDT rail) was deleted in the v3 reset — all recoverable from git history.

## v3 mint flow (the product)
1. **Pick a source image** — Telegram profile photo or upload (`/api/mint/avatars`, `/avatar/select`, `/avatar/upload`; pure `avatar-handler.ts` + composer `avatar.ts`). Sources are normalized to 640×640 PNG via **jimp** (pure JS — no native deps) and saved under `data/<name>/source.png`; uploads are JPEG/PNG only, ≤ 8 MB (`@fastify/multipart`, registered only inside the avatar plugin scope with `attachFieldsToBody: true`).
2. **Paid generation tries** — `POST /api/mint/generate` debits `GENERATION_TRY_COST_VOTES` (default 100) per try via `debitVotes` CAS (`BalanceChangeType.Generation`); Stability pixel-art img2img + ChatGPT description; **refund on generation failure** (`addPoints` same type). Draft is private (state → `WaitNothing`, clears a decline) until the user submits. No floor, no eligibility queue — pay-per-try is the anti-spam (the v2 escalating floor / `mint-floor.ts` was removed).
3. **Submit** — `POST /api/mint/submit` (requires draft + bound wallet) flips state → `Submited` and **pushes the image to every admin** (`config.BOT_ADMINS`) with ✅ Approve / ❌ Decline inline buttons. Notify failures never fail the submit (admins still have `/queue`).
4. **Admin verdict** — `mint-action.ts` callback (`MintAction.Approve|Decline`) → pure `queue-approval-handler.ts`: Approve = CAS `claimUserForMint` (double-approve mints exactly once) → IPFS pin on our own kubo node (`ipfs.ts`) → `NftItem.deployNFT` → mint-before-flip → `markUserMinted`; Decline = `setUserRework` + user notification (paid tries stay spent; user regenerates and resubmits).
5. **Gate (v4)** — entry to the game requires **holding a Cube Worlds NFT in the bound wallet**. `POST /api/pass/scan` lists the wallet's collection items via toncenter v3 (`pass.ts` composer, pure `pass-handler.ts`, cap 20); `POST /api/pass/select { index }` re-checks ownership (403 `not_owned`) and stores `User.pass` (`{ index, address, name, image, verifiedAt }`). Login returns `holder`/`pass`/`username` and revalidates ownership when `verifiedAt` is older than 1 h (gone → `$unset pass`; provider error → keep, log). Rebinding to a different wallet clears `pass`. `/api/mint/status` still drives the forge; minted users press ENTER WORLD I → scan. NFT images are **never loaded from a public IPFS gateway** (they 429 browsers): `passImageUrl()` in `login-payload.ts` rewrites any `ipfs://`/gateway URL to `GET /api/pass/image/*`, served by the disk cache in `ipfs-cache.ts` (pure, testable) wired in `pass.ts`. The cache tries gateways in order (our own node's `IPFS_GATEWAY_URL` first, then `ipfs.io`, `dweb.link`), sniffs magic bytes (that is also the "is it an image" check), dedupes concurrent fetches per CID, and is **bounded** — 8 MB/file, 256 MB total with oldest-first eviction — because the route is unauthenticated (an `<img>` src carries no initData) and is therefore a write primitive for any CID. `/pass/scan` and `/pass/select` warm the cache for the passes they return, so the picker does not wait on a cold gateway (~6 s first fetch, ~1 ms cached).

## Bali (the game, slices 1+2)
Every place is one game-theory engine reading the pass's 120 on-chain traits (`User.pass.traits`, fetched from the item content JSON at `/api/pass/select`, backfilled by `/api/world/state`). One `Visit` per holder per 8-hour window (`windowId = floor(now / 8h)`, UTC). Stake is debited on commit via `debitVotes` (`BalanceChangeType.Stake`), payout credited once at resolution (`Payout`; refunds are positive `Stake` rows). Places and numbers: `src/game/places.ts` (14 places, all open). Engines are pure, one file each in `src/game/engines/`: minority (Ubud/Batur/Lovina/Tanah Lot, no move), split-steal (Canggu: help|steal), commons (Besakih/Lembongan: give|take), hawk-dove (Kuta: hawk|dove), heist (Uluwatu: loyal|betray), all-pay (Seminyak: bid1|bid2|bid3 — the only player-chosen stake, fixed tiers via `stakeFor(place, move)`, `PlaceDef.bids`), volunteer (Amed: dive|wait), stag-hunt (Nusa Penida: stag|hare), ultimatum (Gili: fair|greedy|strict). Shared `engines/helpers.ts` (`pairVisits`, `shuffle`, `splitByWeight`). Every engine refunds (`refund: true`) a stake it cannot play; `partnerId` on an outcome makes the resolver append `· with <pass name>` and store `Visit.partnerPass`. `/api/world/state` exposes `moves` (and `bids`) per place so the frontend never hardcodes them. Resolver: `src/game/resolver.ts` (pure, DI) + `resolver-start.ts` (60 s tick, not in STAGING mode) — claims a `Window` lock, CAS-resolves each visit before paying (at-most-once), bumps `User.rep`, notifies via bot (non-fatal). API: `/api/world/state|visit|history` (holder-gated, 403 `holder_required`) and public `GET /api/world/pass/:index`. Admin `/resolve` forces the current window on staging/dev only.

**Window Gazette**: after paying a window the resolver composes a public recap (`src/game/gazette.ts`, pure — lines from moves/payouts/rep only, so a concealed steal prints `Someone robbed X`), stores it on `Window.recap`, posts Telegram-HTML to every `COMMUNITY_CHAT_IDS` chat (names link `startapp=pass_<index>`), and serves it at public `GET /api/world/gazette`. Zero-visit windows publish nothing. **Challenges**: `POST /api/world/challenge { index, move }` creates (or reuses) the caller's Canggu visit and DMs the target the normal `meet_<code>` link (`sendChallenge` dep, `createWorldHandler(bot.api)`); 3 per visit (`Visit.challengesSent` CAS), `delivered:false` when the DM fails. Deep links: `startapp=bali_<place>`, `meet_<inviteCode>`, `pass_<index>`.

## $CUBE sources
- **Daily claim** (cooldown + streak ×multiplier) — `/api/users/claim`, `/claim/status`.
- **Referrals** — `/start` param → `referId` on `/api/auth/login` stores `referalId`; the referrer is credited `REFERRAL_MINT_REWARD_VOTES` (default 200) **when the invitee's pass is minted** — human-gated ⇒ unfarmable. Wired inside the approve path (`rewardReferrer` dep, non-fatal, at-most-once via the mint CAS).
- **TON donations** — watcher (`subscription-core.ts`/`subscription.ts`) credits votes for TON sent **from the bound wallet** (`findUserByAddress` → `addPoints(..., Donation)`). Donation target address = `COLLECTION_OWNER`, exposed via `GET /api/public/config`.
- **Telegram Stars top-up** — `POST /api/users/topup/invoice` (pure `topup-invoice-handler.ts` + composer `topup-invoice.ts`, `createInvoiceLink` currency `XTR`); bot `topup` feature handles `pre_checkout_query` + `successful_payment`; payload `cube-topup:<userId>:<stars>:<votes>` round-trips through Telegram (tamper-proof, honors the quoted rate `STARS_TOPUP_VOTES_PER_STAR`, default 10/⭐). Idempotent on `telegram_payment_charge_id` via unique `StarsPurchase.chargeId` — record-then-credit, replay is a no-op.
- **Community tips** — pass holders react `TIP_EMOJI` (default 🧊) or reply `/tip` in `COMMUNITY_CHAT_IDS`; the author gets `TIP_VOTES` (50) as `BalanceChangeType.Tip`. Allowance per holder per UTC day = `TIP_BASE_PER_DAY` (3) + floor((rep.helped+rep.gave)/`TIP_REP_PER_EXTRA` (100)); computed from the `Tip` ledger (unique on chat+message+tipper ⇒ re-reactions are no-ops, record-then-credit). Reactions need the bot as chat admin, a `ChatMessage` index (7-day TTL) supplies the author. Strangers get a `User` shell (`joinedViaChat`) and one chat nudge (`communityNudgedAt`). `src/bot/features/community/*`, pure `give-tip.ts`.
- **Chat invites** — `POST /api/users/community` mints a personal `createChatInviteLink` per chat (name = user id, cached in `User.inviteLinks`); `chat_member` join sets `referalId` + `joinedViaChat` (first link wins, wallet-bound users untouched). `/api/auth/login` CAS-stamps `firstLoginAt`; on the first login of a `joinedViaChat` user the inviter gets `INVITE_LOGIN_REWARD_VOTES` (20) as `Invite`. Boot migration `ensureFirstLoginMigration` back-fills `firstLoginAt` for pre-existing users.

`BalanceChangeType`: Initial, Deposit, Withdraw, Dice/Task/Trade (legacy), Referral, Donation, Claim, **Generation** (sink), **StarsTopup** (faucet), **Stake**/**Payout** (Bali), **Tip**, **Invite**.

## Commands
```bash
npm install && npm --prefix src/frontend install
npm run dev                                      # Full app at :3000 — API + bot + frontend HMR (embedded vite)
npm --prefix src/frontend run dev                # Optional: frontend-only vite (port 5173, no /api)
npm run build:all                                # Backend (tsc) + landing + frontend (vite)
npm run lint && npm run typecheck && npm run test:backend  # all quality checks
NODE_ENV=test node --import tsx --test src/backend/mint-handler.test.ts  # single test file
npm run smoke:api                                # boots the REAL app (STAGING, fake secrets, throwaway Mongo) and drives the API end-to-end; SMOKE_MONGO_URI overrides mongodb-memory-server
```

## Frontend (React, `src/frontend`)
- Vite 8 + React 19 + TypeScript + `@tonconnect/ui-react`; served under **/game** (landing owns the root; Telegram Mini App URL must point at /game).
- Design system from the "Cube Worlds Game Screens" handoff (zip in repo root): Press Start 2P + VT323 (Google Fonts), dark-purple palette + gold, hard pixel edges — tokens and shared classes in `src/theme.css` (`.px-btn`, `.px-card`, `.px-label`…).
- Screens (`App.tsx` state machine): `TitleScreen` (loading/ready/error+RETRY) → holder ? `Hub` : `Fork` → `MintFlow` (username gate: no @username = no forge; wallet at submit via `WalletScreen`; minted → ENTER WORLD I) | `WalletScreen` (idle/connecting/rejected/bound/taken) → `PassScan` (scanning/found picker/none/not-indexed/failed) → `Hub` tabs HUB · HERO (`HeroTab`, SWITCH PASS) · EARN (`EarnPanel`, numbers from `/api/public/config`). `DailyClaim` is shared by Hub and EARN.
- Wallet binding (`hooks/useWalletBind.ts`): nonce → `setConnectRequestParameters({ tonProof })` → modal → `onStatusChange` proof → `POST /api/auth/set-wallet`. Each rebind disconnects first (fresh nonce, proof only arrives during connect).
- No Buffer polyfill needed anymore — the frontend no longer imports `@ton/core` (the old `polyfills.ts` died with the Vue app).

## Critical Gotchas
- **Tests use Node.js built-in test runner** (`node --test`), not Jest/Vitest. 586 tests / 67 files; run `npm run test:coverage` for the report.
- **`NODE_ENV=test` and config**: `src/config.ts` is a Proxy that throws on any property read in test mode. Tests must not transitively import `#root/config`. Handlers needing config/bot/chain deps are split `foo-handler.ts` (pure, testable) + `foo.ts` (composer). Composers taking the bot: `createMintHandler(bot.api)`, `createAvatarHandler(bot)`, `createTopupInvoiceHandler(bot.api)`, `createWorldHandler(bot.api)` — wired in `server.ts`.
- **`folderPath()`/`userFilePath()`** from `src/common/helpers/files.ts` for all user-derived file paths — sanitizes and guards against traversal out of `./data/`.
- **Claim locking**: in-process promise chain (`claimLocks` Map) — single-process only.
- **Path aliases**: `#root/*` → `./build/src/*` (backend), `@/*` → `./src/*` (frontend).
- **ESM only**, no CommonJS. No semicolons, single quotes, 2-space indent.
- **One vite copy per process**: root and `src/frontend` each have a vite install; loading both copies of rolldown's native binding in one process **segfaults on dlopen**. In dev, `server.ts` dynamically imports vite from `src/frontend/node_modules` — never add a top-level `import 'vite'` to backend code.
- **Fatal startup errors**: the top-level catch in `main.ts` uses `console.error`, not `logger` — pino's worker-thread transport can't flush before `process.exit(1)`.
- **`BOT_WEBHOOK_SECRET`** is only required in webhook mode (post-parse check in `config.ts`); empty is valid in polling mode.
- **Model index conventions**: `unique: true` alone (it creates the index); single-field secondary indexes go in class-level `@index()` decorators; schemaless `meta` bags need `options: { allowMixed: Severity.ALLOW }`.
- **The image is a prod-only install**: `Dockerfile` runs `npm ci --omit=dev` and boots `tsx ./src/main.ts`, so **tsx is a runtime dependency**. Never `npm i -D` a package that already lives in `dependencies` — npm moves it, every local check still passes (they install dev deps), and the container crash-loops on deploy. The last two steps of the `quality` CI job catch it.
- **bigint in responses**: fastify's JSON serializer throws on bigint — always `.toString()` votes/costs in handler responses.

## Handler Pattern (DI)
```ts
export interface FooHandlerDependencies { findUser: (id) => Promise<User | null> }
function createDefaultDependencies(): FooHandlerDependencies { /* prod deps */ }
export function buildFooHandler(deps = createDefaultDependencies()) {
  return async function(ctx) { /* ... */ }
}
// Tests: buildFooHandler({ findUser: mockFn })
```
Reference tests: `mint-handler.test.ts` (route handler), `topup-handler.test.ts` (bot payment logic), `queue-approval-handler.test.ts` (state machine).

## Auth
All authenticated endpoints validate Telegram's `initData` (HMAC + 24h expiry) → `user.id` → MongoDB. `POST /api/auth/login` upserts (`findOrCreateUser`), **syncs `user.name` from initData** (`username` → `first_name` fallback — nothing else sets it for webview-only users; admin captions + `data/<name>/` folders rely on it), and returns `{ balance, minted, mintState, wallet }`.

### Wallet binding (TON Connect ton_proof)
1. `POST /api/auth/wallet-nonce` → stateless HMAC payload (`<userId>:<expiresAtMs>:<rand>:<hmac(BOT_TOKEN)>`, 5-min TTL).
2. Frontend passes it via `setConnectRequestParameters` before opening the wallet modal.
3. `POST /api/auth/set-wallet` (`ton-proof.ts → verifyProof`): payload HMAC + expiry + userId match, wallet timestamp ±5 min, domain = host of `WEB_APP_URL`, address hash = `Cell.fromBoc(walletStateInit)[0].hash()`, Ed25519 signature over the canonical TON Connect message.
4. `set-wallet` answers **409 `wallet_taken`** when the address belongs to another account; the frontend `post()` helper returns JSON envelopes for non-2xx so `code` reaches the UI.

## Bot
Middleware order: `autoRetry → updateLogger (dev) → autoChatAction → hydrate → session → slapReaction → i18n → community (group chats, swallows) → attachUser → queueMenu → [features]`.

Features (`src/bot/index.ts`): start, help, queue (admin: `/queue` browser + Approve/Decline callbacks), parameters (admin), collection (admin), stats, whales, line, transaction (admin), user (admin), resolve (admin: `/resolve` forces the current Bali window on staging/dev), **topup** (Stars `pre_checkout_query` + `successful_payment`), **community** (mounted before attachUser: message indexer, 🧊 reaction / `/tip` tips, invite-link joins — only in `COMMUNITY_CHAT_IDS`), then `removedCommandsFeature` (points `/dice`, `/mint`, `/play`… to the Mini App) and `unhandledFeature` last.

## Security
- Leaderboard pagination: limit 1–100, skip ≥ 0.
- Random strings: `node:crypto.randomBytes`.
- Upload boundary: mime allowlist (JPEG/PNG) + 8 MB multipart limit + jimp re-encode to PNG (strips whatever the client claimed the file was).
- Rate limits per route in `server.ts` (`/api/mint/generate` 6/min — it's a paid Stability call).
- Rate limits: `/api/pass/scan` and `/api/pass/select` 10/min (toncenter call).
- Rate limits: `/api/world/*` — `state` 60/min, `visit` 10/min, `history` 30/min, `pass/:index` (public) 60/min, `gazette` (public) 60/min, `challenge` 5/min (sends a Telegram DM).
- Rate limits: `/api/users/community` 30/min (Telegram getChat/createChatInviteLink).

## Deploy notes
- **Prod deploys are fenced**: `.kamal/hooks/pre-deploy` aborts any non-staging deploy unless `PROD_CUTOVER=yes` is in the environment (`PROD_CUTOVER=yes kamal deploy`). Never set it on the user's behalf — the cutover is their call. `-d staging` passes untouched.
- Production still runs **v1**; this tree replaces it wholesale on cutover. Before deploy: `CHECK_MONGO_URI=<prod> npx tsx scripts/check-prod-users.ts` — read-only; blocks on duplicate wallets/ids (v3 unique indexes), non-BigInt-castable votes, unknown states; warns on v1 `WaitWallet`/`WaitDescription` (reset to `WaitNothing` at boot by `ensureLegacyStateMigration`), stuck mint claims, missing names, old-host `data/` paths.
- `STAGING=true` boots API-only (no tx loop, no Telegram engagement).
- Stale env keys from v2 (`XROCKET_*`, `ADSGRAM_*`, `SEASON_PASS_*`, `MINT_FLOOR_*`, …) are ignored by the config schema; new optional keys: `GENERATION_TRY_COST_VOTES`, `STARS_TOPUP_VOTES_PER_STAR`, `REFERRAL_MINT_REWARD_VOTES`, `TIP_EMOJI`, `TIP_VOTES`, `TIP_BASE_PER_DAY`, `TIP_REP_PER_EXTRA`, `COMMUNITY_CHAT_IDS`, `INVITE_LOGIN_REWARD_VOTES`.
- **Community chats**: the bot must be admin in every `COMMUNITY_CHAT_IDS` chat with the "invite users" right, and `BOT_ALLOWED_UPDATES` is a **replacement allowlist, not an addition** — set it to the full array `["message","edited_message","callback_query","pre_checkout_query","my_chat_member","chat_member","message_reaction"]` (dropping any of the non-community entries silently breaks admin mint-approval buttons, Stars top-up, or bot join tracking). Deploy dark (`COMMUNITY_CHAT_IDS=[]`), then set the ids. Holders with anonymous reactions produce no update — `/tip` is the fallback.
- Pre-deploy: `npm run smoke:api` (all secrets overridden with fakes — it can never hit a paid API or the live bot).
- **Staging bot**: `kamal deploy -d staging` → @cubeworldsbot at https://staging.cubeworlds.club (`config/deploy.staging.yml` + `.kamal/secrets.staging`; own service name/DB `cube-worlds-bot-staging`/volume `/srv/cube_worlds_staging/data`). Shares chain keys + admins with prod, so an admin Approve there mints a real NFT.
- **IPFS node**: all pass art/metadata is pinned on one kubo container run from the infra repo (`servers/axveer/kubo`, `docs/runbook-kubo.md`), docker network `ipfs_net` (joined in `.kamal/hooks/post-deploy`). Keys `IPFS_API_URL` / `IPFS_GATEWAY_URL` default to `http://kubo:5001` / `:8080`. The RPC is unauthenticated — never publish it. `scripts/rescue-pins.ts` re-pins everything from the chain.
- `/tonconnect-manifest.json` is generated from `WEB_APP_URL` (ton_proof domain check), not a static landing file.
