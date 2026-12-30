import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import FormData from 'form-data'
import fetch from 'node-fetch'
import { imageContentType, saveImage, saveJSON } from '#root/common/helpers/files'
import { config } from '#root/config'

interface MinimalResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
  json: () => Promise<unknown>
}

export interface IPFSClientDependencies {
  fetch: (
    url: string,
    init?: {
      method?: string
      headers?: Record<string, string>
      body?: unknown
      signal?: AbortSignal
    },
  ) => Promise<MinimalResponse>
  readFile: (filePath: string) => Promise<Buffer>
  apiUrl: () => string
  saveImage: (username: string, filename: string, buffer: Buffer) => string
  saveJSON: (adminIndex: number, username: string, json: object) => string
}

function createDefaultIPFSDependencies(): IPFSClientDependencies {
  return {
    fetch: fetch as unknown as IPFSClientDependencies['fetch'],
    readFile: (filePath) => fs.readFile(filePath),
    apiUrl: () => config.IPFS_API_URL,
    saveImage,
    saveJSON,
  }
}

export function buildIPFSClient(
  dependencies: IPFSClientDependencies = createDefaultIPFSDependencies(),
) {
  async function addToNode(buffer: Buffer, filename: string): Promise<string> {
    const form = new FormData()
    form.append('file', buffer, { filename })
    const apiUrl = dependencies.apiUrl()

    const response = await dependencies
      .fetch(`${apiUrl}/api/v0/add?pin=true&cid-version=0`, {
        method: 'POST',
        headers: form.getHeaders(),
        body: form,
        // A hung node would hold the mint claim forever.
        signal: AbortSignal.timeout(60_000),
      })
      .catch((error: Error) => {
        throw new Error(`IPFS node ${apiUrl} unreachable: ${error.message}`)
      })
    if (!response.ok) {
      throw new Error(
        `IPFS node add failed: ${response.status} ${await response.text()}`,
      )
    }
    // Without this check `ipfs://undefined` would be minted on-chain for good.
    const { Hash: hash } = (await response.json()) as { Hash?: string }
    if (!hash) throw new Error('IPFS node returned no Hash')
    return hash
  }

  async function download(url: string): Promise<Buffer> {
    const response = await dependencies.fetch(url)
    if (!response.ok) throw new Error(`Draft image ${url} answered ${response.status}`)
    return Buffer.from(
      await (response as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer(),
    )
  }

  // `imageURL` is a local path for drafts generated in the Mini App, http(s) for v1 ones.
  async function pinImageURLToIPFS(
    adminIndex: number,
    username: string,
    imageURL: string,
  ): Promise<string> {
    const buffer = imageURL.startsWith('http')
      ? await download(imageURL)
      : await dependencies.readFile(imageURL)
    // An error page pinned here would be minted on-chain for good.
    if (!imageContentType(buffer)) throw new Error(`Draft ${imageURL} is not an image`)
    const imageFileName =
      imageURL.slice((imageURL.lastIndexOf('/') ?? 0) + 1) ?? ''
    const fileExtension = imageFileName.split('.').pop()
    const newFileName = `${username}_${adminIndex}.${fileExtension}`
    dependencies.saveImage(username, newFileName, buffer)

    return addToNode(buffer, newFileName)
  }

  async function pinJSONToIPFS(
    adminIndex: number,
    username: string,
    json: object,
  ): Promise<string> {
    dependencies.saveJSON(adminIndex, username, json)
    return addToNode(
      Buffer.from(JSON.stringify(json)),
      `${username}_${adminIndex}.json`,
    )
  }

  return { pinImageURLToIPFS, pinJSONToIPFS }
}

const defaultClient = buildIPFSClient()

export const pinImageURLToIPFS = defaultClient.pinImageURLToIPFS
export const pinJSONToIPFS = defaultClient.pinJSONToIPFS

// Our own cached image route: Telegram fetches photo URLs itself, and a public
// gateway is too slow at finding a seconds-old pin.
export function linkToIPFSImage(hash: string) {
  return new URL(`/api/pass/image/${hash}`, config.WEB_APP_URL).href
}

// The image route rejects non-images, so JSON goes through a public gateway.
export function linkToIPFSJson(hash: string) {
  return `https://ipfs.io/ipfs/${hash}`
}
