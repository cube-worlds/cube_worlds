import type { Api } from 'grammy'
import type { ForgeDependencies } from '#root/common/helpers/forge'
import type { MintHandlerDependencies, MintUser } from './mint-handler'
import fs from 'node:fs/promises'
import path from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { InputFile } from 'grammy'
import { approveDeclineKeyboard } from '#root/bot/keyboards/queue-menu'
import { sanitizeFilename, saveImage } from '#root/common/helpers/files'
import { buildForge } from '#root/common/helpers/forge'
import { normalizeToSquarePng } from '#root/common/helpers/images'
import { BalanceChangeType } from '#root/common/models/Balance'
import {
  addPoints,
  debitVotes,
  findUserById,
  UserState,
} from '#root/common/models/User'
import { config } from '#root/config'
import { logger } from '#root/logger'
import { defaultParseInitData, defaultValidateInitData } from './init-data'
import { buildMintHandler } from './mint-handler'

function toMintUser(user: NonNullable<Awaited<ReturnType<typeof findUserById>>>): MintUser {
  return {
    id: user.id,
    votes: user.votes,
    state: user.state,
    minted: user.minted,
    nftUrl: user.nftUrl,
    image: user.image,
    description: user.nftDescription,
    avatar: user.avatar,
    wallet: user.wallet,
    name: user.name,
  }
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

async function readImageDataUrl(filePath: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(filePath)
    const mime = MIME_BY_EXT[path.extname(filePath).toLowerCase()] ?? 'image/png'
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

function adminCaption(user: MintUser): string {
  const name = user.name ? `@${user.name}` : String(user.id)
  return [
    '🖼 Mint request',
    `User: ${name} (${user.id})`,
    `Votes: ${user.votes}`,
    `Wallet: ${user.wallet ?? '—'}`,
    '',
    user.description ?? '',
  ].join('\n')
}

let anthropic: Anthropic | undefined

// No retries: 40 s here + 60 s for the image must fit the proxy's 120 s limit.
function gateway(): Anthropic {
  anthropic ??= new Anthropic({
    baseURL: config.AI_GATEWAY_URL,
    apiKey: config.AI_GATEWAY_KEY,
    timeout: 40_000,
    maxRetries: 0,
  })
  return anthropic
}

export const forgeDependencies: ForgeDependencies = {
  createMessage: params => gateway().messages.create(params),
  fetch,
  textModel: () => config.AI_TEXT_MODEL,
  imageModel: () => config.AI_IMAGE_MODEL,
  imageApiKey: () => config.OPENROUTER_API_KEY,
  normalize: normalizeToSquarePng,
}
const forge = buildForge(forgeDependencies)

function createDefaultDependencies(api: Api): MintHandlerDependencies {
  const tryCost = () => BigInt(config.GENERATION_TRY_COST_VOTES)
  return {
    validateInitData: defaultValidateInitData,
    parseInitData: defaultParseInitData,
    findMintUser: async (id) => {
      const user = await findUserById(id)
      return user ? toMintUser(user) : null
    },
    tryCost,
    debitTry: (userId) =>
      debitVotes(userId, tryCost(), BalanceChangeType.Generation),
    refundTry: async (userId) => {
      await addPoints(userId, tryCost(), BalanceChangeType.Generation)
    },
    generateDraft: async (user) => {
      if (!user.avatar) throw new Error('No avatar to generate from')
      const name = user.name ?? String(user.id)
      const { image, description } = await forge({
        source: await fs.readFile(user.avatar),
        name,
      })
      return {
        image: saveImage(name, `${sanitizeFilename(name)}_0.png`, image),
        description,
      }
    },
    persistDraft: async (userId, image, description) => {
      const user = await findUserById(userId)
      if (!user) throw new Error('User not found')
      user.image = image
      user.nftDescription = description
      // A fresh draft is private until the user submits it; this also clears a
      // prior admin decline (Rework).
      user.state = UserState.WaitNothing
      await user.save()
    },
    submitDraft: async (userId) => {
      const user = await findUserById(userId)
      if (!user) throw new Error('User not found')
      user.state = UserState.Submited
      await user.save()
    },
    // Push the submitted draft to every admin with Approve / Decline buttons.
    notifyAdmins: async (user) => {
      if (!user.image) throw new Error('No draft image to send')
      const caption = adminCaption(user)
      const reply_markup = approveDeclineKeyboard(user.id, user.description)
      for (const adminId of config.BOT_ADMINS) {
        const photo = user.image.startsWith('http')
          ? user.image
          : new InputFile(user.image)
        await api.sendPhoto(adminId, photo, { caption, reply_markup })
      }
    },
    readImageDataUrl,
    logError: (message) => logger.error(message),
  }
}

export function createMintHandler(api: Api) {
  return buildMintHandler(createDefaultDependencies(api))
}
