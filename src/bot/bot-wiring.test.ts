/* eslint-disable test/no-import-node-test */
import type { Update } from '@grammyjs/types'
import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'
import { MongoMemoryServer } from 'mongodb-memory-server'
import mongoose from 'mongoose'

// Every other bot test drives a composer with a hand-rolled context stub, so
// none of them touch grammy itself: not the Update -> Context construction,
// not the plugin chain, not command routing. A grammy or @grammyjs/types bump
// can therefore break the real wiring with the whole suite still green — the
// exact hole the 1.43 -> 1.46 bump had to be checked past by hand.
//
// This boots the REAL createBot() and pushes real Updates through it.

// createBot and the features it imports read #root/config, whose Proxy throws
// unless the env parses — so populate a full fake env BEFORE importing the
// bot. A static import would be hoisted above this and blow up, hence the
// dynamic import below. Same fakes as scripts/smoke-api.ts: nothing here can
// reach Telegram or any paid API.
process.env.NODE_ENV = 'production'
process.env.LOG_LEVEL = 'silent'
process.env.BOT_MODE = 'polling'
process.env.BOT_TOKEN = '123456789:WIRING-FAKE-TOKEN-abcdef'
process.env.BOT_NAME = 'cube_worlds_bot'
process.env.BOT_ADMINS = '[]'
process.env.BOT_WEBHOOK = ''
process.env.BOT_WEBHOOK_SECRET = ''
process.env.STAGING = 'true'
process.env.WEB_APP_URL = 'https://wiring.test/game'
process.env.COLLECTION_ADDRESS = 'EQWiringCollection'
process.env.COLLECTION_OWNER = 'EQWiringOwner'
process.env.MNEMONICS = 'wiring test mnemonics never used'
process.env.TONCENTER_API_KEY = 'wiring'
process.env.AI_GATEWAY_KEY = 'wiring-invalid-key'
process.env.OPENROUTER_API_KEY = 'wiring-invalid-key'
process.env.TELEMETREE_API_KEY = 'wiring'
process.env.TELEMETREE_PROJECT_ID = 'wiring'

const mongo = await MongoMemoryServer.create()
process.env.MONGO = mongo.getUri()
await mongoose.connect(mongo.getUri(), { dbName: 'wiring' })

const { createBot } = await import('#root/bot/index')

const BOT_INFO = {
  id: 123456789,
  is_bot: true as const,
  first_name: 'Cube Worlds',
  username: 'cube_worlds_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  // Added by @grammyjs/types 5.0.0. Spelling this literal out is deliberate:
  // it is typed as UserFromGetMe, so a top-level types version that drifts
  // from grammy's bundled copy fails typecheck right here.
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
}

interface ApiCall { method: string, payload: Record<string, unknown> }

// Supplying botInfo keeps handleUpdate from calling getMe, and the
// transformer answers every outgoing call locally — so the fake token is
// never presented to Telegram.
function makeBot() {
  const calls: ApiCall[] = []
  const bot = createBot(process.env.BOT_TOKEN as string, {
    config: { botInfo: BOT_INFO },
  })
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> })
    // hydrate() wraps returned messages, so sendMessage has to answer with a
    // Message-shaped result or the plugin trips on its own success path.
    const result = method === 'sendMessage'
      ? {
          message_id: calls.length,
          date: Math.floor(Date.now() / 1000),
          chat: { id: 42, type: 'private' },
          text: String((payload as { text?: string }).text ?? ''),
        }
      : true
    return { ok: true, result } as never
  })
  return { bot, calls }
}

function messageUpdate(text: string, updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 42, type: 'private', first_name: 'Tester' },
      from: { id: 4242, is_bot: false, first_name: 'Tester', language_code: 'en' },
      text,
      entities: text.startsWith('/')
        ? [{ type: 'bot_command' as const, offset: 0, length: text.split(' ')[0].length }]
        : [],
    },
  } as Update
}

test('createBot routes a real /start Update through the whole middleware chain', async () => {
  const { bot, calls } = makeBot()

  await bot.handleUpdate(messageUpdate('/start', 1))

  // errorHandler only logs, so a broken chain surfaces as silence here rather
  // than as a throw — assert on the reply actually going out.
  const sent = calls.filter((c) => c.method === 'sendMessage')
  assert.equal(sent.length, 1, 'the start command replied exactly once')
  assert.equal(sent[0].payload.chat_id, 42)
  // Pin the START handler specifically, not merely "something answered":
  // unhandledFeature also replies to /start if startFeature is unwired, so a
  // length check passes even with the command routing gone. The locale text
  // plus the disabled link preview are unique to buildStartCommandHandler.
  assert.match(String(sent[0].payload.text), /Welcome to/)
  assert.deepEqual(sent[0].payload.link_preview_options, { is_disabled: true })
})

test('attachUser upserts the Telegram user into mongo on first contact', async () => {
  const { bot } = makeBot()
  const { findUserById } = await import('#root/common/models/User')

  assert.equal(await findUserById(5150), null, 'user does not exist yet')

  const update = messageUpdate('/start', 2)
  ;(update.message as { from: { id: number } }).from.id = 5150
  await bot.handleUpdate(update)

  const user = await findUserById(5150)
  assert.ok(user, 'attachUser created the user')
  assert.equal(user.id, 5150)
})

test('an unknown command still reaches a handler instead of falling through', async () => {
  const { bot, calls } = makeBot()

  await bot.handleUpdate(messageUpdate('/definitely_not_a_command', 3))

  assert.ok(
    calls.some((c) => c.method === 'sendMessage'),
    'unhandledFeature answered the unknown command',
  )
})

test('updates from a group chat get no reply and create no user', async () => {
  const { bot, calls } = makeBot()
  const { findUserById } = await import('#root/common/models/User')
  const chat = { id: -100777, type: 'supergroup' as const, title: 'EN' }
  const from = { id: 6161, is_bot: false, first_name: 'Tester' }
  const date = Math.floor(Date.now() / 1000)

  for (const [i, text] of ['hello world', '/start', '/tip'].entries()) {
    const update = messageUpdate(text, 10 + i)
    Object.assign(update.message!, { chat, from })
    await bot.handleUpdate(update)
  }
  await bot.handleUpdate({
    update_id: 20,
    message_reaction: {
      chat,
      message_id: 10,
      user: from,
      date,
      old_reaction: [],
      new_reaction: [{ type: 'emoji', emoji: '🧊' }],
    },
  } as unknown as Update)
  await bot.handleUpdate({
    update_id: 21,
    chat_member: {
      chat,
      from,
      date,
      old_chat_member: { status: 'left', user: from },
      new_chat_member: { status: 'member', user: from },
    },
  } as unknown as Update)

  assert.deepEqual(calls, [])
  assert.equal(await findUserById(6161), null)
})

test('a pre_checkout_query carries no chat and still reaches the top-up handler', async () => {
  const { bot, calls } = makeBot()

  await bot.handleUpdate({
    update_id: 30,
    pre_checkout_query: {
      id: 'pcq',
      from: { id: 4242, is_bot: false, first_name: 'Tester' },
      currency: 'XTR',
      total_amount: 50,
      invoice_payload: 'cube-topup:4242:50:500',
    },
  } as unknown as Update)

  assert.ok(calls.some(c => c.method === 'answerPreCheckoutQuery'))
})

test('a new account gets the starting grant exactly once under concurrent first contact', async () => {
  const { findOrCreateUser, findUserById } = await import('#root/common/models/User')
  const { getAggregatedBalance, getUserBalanceRecords } = await import('#root/common/models/Balance')
  assert.equal(await getAggregatedBalance(8101), 0n)
  await Promise.all(Array.from({ length: 5 }, () => findOrCreateUser(8101)))
  assert.equal((await findUserById(8101))!.votes, 1000n)
  const rows = await getUserBalanceRecords(8101)
  assert.deepEqual(rows.map(r => [r.type, r.amount]), [[0, 1000n]])
})

test('an existing account keeps its balance', async () => {
  const { debitVotes, findOrCreateUser } = await import('#root/common/models/User')
  await findOrCreateUser(8102)
  await debitVotes(8102, 400n, 9)
  assert.equal((await findOrCreateUser(8102))!.votes, 600n)
})

test('a failed grant ledger write leaves no account behind, so the next contact starts clean', async (t) => {
  const { findOrCreateUser, findUserById } = await import('#root/common/models/User')
  const save = t.mock.method(mongoose.models.Balance.prototype, 'save', async () => {
    throw new Error('ledger down')
  })
  await assert.rejects(findOrCreateUser(8103), /ledger down/)
  assert.equal(await findUserById(8103), null)
  save.mock.restore()
  assert.equal((await findOrCreateUser(8103))!.votes, 1000n)
})

test('only a draft that is in review can be claimed for minting, and only once', async () => {
  const { claimUserForMint, findOrCreateUser, UserState } = await import('#root/common/models/User')
  const user = (await findOrCreateUser(8104))!
  assert.equal(await claimUserForMint(8104), false, 'never submitted')
  user.state = UserState.Submited
  await user.save()
  assert.equal(await claimUserForMint(8104), true)
  assert.equal(await claimUserForMint(8104), false, 'already claimed')
})

test.after(async () => {
  await mongoose.disconnect()
  await mongo.stop()
})
