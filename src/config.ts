import process from 'node:process'
import { API_CONSTANTS } from 'grammy'
import { parseEnv, port, z } from 'znv'
import 'dotenv/config'

function createConfigFromEnvironment(environment: NodeJS.ProcessEnv) {
  const config = parseEnv(environment, {
    NODE_ENV: z.enum(['development', 'production']),
    LOG_LEVEL: z
      .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
      .default('info'),
    BOT_MODE: {
      schema: z.enum(['polling', 'webhook']),
      defaults: {
        production: 'webhook' as const,
        development: 'polling' as const,
      },
    },
    BOT_TOKEN: z.string(),
    BOT_NAME: z.string().default('cube_worlds_bot'),
    BOT_WEBHOOK: z.string().default(''),
    // Empty ⇒ unset; required in webhook mode (enforced after parsing below).
    // The empty-string escape keeps polling mode bootable without a secret —
    // a bare .min(16).default('') would reject its own default. A refine
    // (not .or(z.literal(''))) because znv doesn't support ZodUnion.
    BOT_WEBHOOK_SECRET: z
      .string()
      .refine(
        s => s === '' || /^[\w-]{16,256}$/.test(s),
        'BOT_WEBHOOK_SECRET must be 16-256 chars of [A-Za-z0-9_-]',
      )
      .default(''),
    BOT_SERVER_HOST: z.string().default('0.0.0.0'),
    BOT_SERVER_PORT: port().default(80),
    BOT_ALLOWED_UPDATES: z
      .array(z.enum(API_CONSTANTS.ALL_UPDATE_TYPES))
      .default([]),
    MONGO: z.string(),
    BOT_ADMINS: z.array(z.number()).default([]),
    // Staging guard: when true, skip the on-chain tx-processing loop AND all
    // Telegram engagement (no setWebhook/polling). Lets us validate boot,
    // mongo, Fastify, SPA + /api on axveer without a second instance touching
    // the live MNEMONICS wallet or hijacking the live webhook. Default off.
    STAGING: z.boolean().default(false),
    WEB_APP_URL: z.string().url(),
    ALLOWED_ORIGINS: z.array(z.string()).default([]),
    // 0 = no proxy: every request's IP is the immediate TCP peer (per-IP rate
    // limits become global). > 0 = behind a reverse proxy: X-Forwarded-For is
    // honored when the peer is a private/loopback address (kamal-proxy, nginx,
    // k8s ingress). The exact count no longer matters — fastify ≥ 5.12
    // rejects hop-count-only trust — it is kept for env compatibility.
    TRUSTED_PROXY_HOPS: {
      schema: z.number().int().min(0).max(10),
      defaults: {
        production: 1,
        development: 0,
      },
    },
    COLLECTION_ADDRESS: z.string(),
    COLLECTION_OWNER: z.string(),
    MNEMONICS: z.string(),
    // Our own kubo node (infra repo), reachable only on docker network ipfs_net.
    IPFS_API_URL: z.string().default('http://kubo:5001'),
    IPFS_GATEWAY_URL: z.string().default('http://kubo:8080'),
    TONCENTER_API_KEY: z.string(),
    TESTNET: z.boolean().default(true),
    STABILITY_API_KEY: z.string(),
    OPENAI_API_KEY: z.string(),
    TELEMETREE_API_KEY: z.string(),
    TELEMETREE_PROJECT_ID: z.string(),
    // Umami website id (public). Empty ⇒ no analytics events (dev, staging, tests).
    UMAMI_WEBSITE_ID: z.string().default(''),
    // Price of one NFT-image generation try, in $CUBE (votes). Tunable.
    GENERATION_TRY_COST_VOTES: z.number().int().default(100),
    // Telegram Stars top-up: $CUBE (votes) credited per 1 Star. Tunable.
    STARS_TOPUP_VOTES_PER_STAR: z.number().int().default(10),
    // $CUBE credited to the referrer when an invited user's pass is minted.
    // Mint approval is human-gated, which makes this reward unfarmable. 0 ⇒ off.
    REFERRAL_MINT_REWARD_VOTES: z.number().int().default(200),
    // Community chats (EN/RU) where holder tips and personal invite links are
    // active. Empty ⇒ the feature is off (no handlers fire, no links minted).
    COMMUNITY_CHAT_IDS: z.array(z.number()).default([]),
    // $CUBE credited to the author of a tipped message.
    TIP_VOTES: z.number().int().min(0).default(50),
    // Tips a pass holder may give per UTC day, before the rep bonus.
    TIP_BASE_PER_DAY: z.number().int().min(0).default(3),
    // +1 daily tip per this much cooperative rep (helped + gave).
    TIP_REP_PER_EXTRA: z.number().int().min(1).default(100),
    // The reaction emoji that tips.
    TIP_EMOJI: z.string().default('🧊'),
    // $CUBE credited to the inviter when a chat-invited user first opens the app.
    INVITE_LOGIN_REWARD_VOTES: z.number().int().min(0).default(20),
  })

  if (config.BOT_MODE === 'webhook') {
    // validate webhook url in webhook mode
    z.string()
      .url()
      .parse(config.BOT_WEBHOOK, {
        path: ['BOT_WEBHOOK'],
      })
    if (!config.BOT_WEBHOOK_SECRET) {
      throw new Error(
        'BOT_WEBHOOK_SECRET is required in webhook mode (16-256 chars, [A-Za-z0-9_-])',
      )
    }
  }

  return {
    ...config,
    isDev: process.env.NODE_ENV === 'development',
    isProd: process.env.NODE_ENV === 'production',
  }
}

export type Config = ReturnType<typeof createConfigFromEnvironment>

let _config: Config | null = null

function getConfig(): Config {
  if (!_config) {
    _config = createConfigFromEnvironment(process.env)
  }
  return _config
}

export const config: Config = new Proxy({} as Config, {
  get(_, prop) {
    return getConfig()[prop as keyof Config]
  },
})
