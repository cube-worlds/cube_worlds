import { Buffer } from 'node:buffer'
import { Jimp, JimpMime } from 'jimp'

// Forge sources and results are both 640×640 PNGs, like the rest of the collection.
const IMAGE_SIZE = 640

export async function normalizeToSquarePng(input: Uint8Array): Promise<Buffer> {
  const image = await Jimp.read(Buffer.from(input))
  image.cover({ w: IMAGE_SIZE, h: IMAGE_SIZE })
  return image.getBuffer(JimpMime.png)
}
