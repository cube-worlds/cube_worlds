/**
 * Runs the real forge (paid calls) on local images, outside the bot and DB.
 * Keys come from the environment / .env, like the app's.
 *
 *   npx tsx scripts/try-forge.ts <outDir> <image>...
 *   AI_TEXT_MODEL=claude-haiku-5-5 npx tsx scripts/try-forge.ts out/haiku photo.png
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { forgeDependencies } from '#root/backend/mint'
import { buildForge } from '#root/common/helpers/forge'
import { normalizeToSquarePng } from '#root/common/helpers/images'

const [outDir, ...images] = process.argv.slice(2)
if (!outDir || images.length === 0) {
  console.error('Usage: npx tsx scripts/try-forge.ts <outDir> <image>...')
  process.exit(1)
}
await fs.mkdir(outDir, { recursive: true })

await Promise.all(images.map(async (file) => {
  const name = path.parse(file).name
  const startedAt = Date.now()
  const forge = buildForge({
    ...forgeDependencies,
    createMessage: async (params) => {
      const message = await forgeDependencies.createMessage(params)
      const text = message.content.map(block => block.type === 'text' ? block.text : '').join('')
      console.log(`${name}: brief (${message.model}): ${text}`)
      return message
    },
  })
  try {
    const { image, description } = await forge({
      source: await normalizeToSquarePng(await fs.readFile(file)),
      name,
    })
    await fs.writeFile(path.join(outDir, `${name}.png`), image)
    await fs.writeFile(path.join(outDir, `${name}.txt`), description)
    console.log(`${name}: ok in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`)
  } catch (error) {
    process.exitCode = 1
    console.error(`${name}: failed: ${(error as Error).message}`)
  }
}))
