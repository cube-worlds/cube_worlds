// Copies every IPFS file the collection depends on into our own kubo node, by
// CID (exact blocks, so CIDs cannot change). Pure: `fetch` is injected.

export type Fetch = (
  url: string,
  init?: { method?: string, headers?: Record<string, string>, signal?: AbortSignal },
) => Promise<{ ok: boolean, status: number, text: () => Promise<string>, json: () => Promise<unknown> }>

export interface ContentUri { index: string, uri: string }

export interface RescueReport {
  chain: { total: number, pinned: number, failed: { cid: string, index: string, error: string }[], cids: string[] }
  other: { total: number, pinned: number, failed: { cid: string, error: string }[] }
  // Content or image uri with no CID in it.
  notOnIpfs: ContentUri[]
}

const PAGE = 1000
const CONCURRENCY = 4
const PIN_ATTEMPTS = 3
const TIMEOUT_MS = 120_000

// '<cid>' or '<cid>/path' from ipfs://… or any gateway URL; null when there is none.
function ipfsPath(uri: string): string | null {
  const match = /^ipfs:\/\/(?:ipfs\/)?([^?#]+)/.exec(uri) ?? /^https?:\/\/[^/]+\/ipfs\/([^?#]+)/.exec(uri)
  return match ? match[1] : null
}

export function rootCid(uri: string): string | null {
  return ipfsPath(uri)?.split('/')[0] || null
}

async function getJson(fetch: Fetch, url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`${url} ${response.status} ${await response.text()}`)
  return response.json()
}

export async function listPinataCids(fetch: Fetch, headers: Record<string, string>): Promise<string[]> {
  const cids: string[] = []
  for (let offset = 0; ; offset += PAGE) {
    const url = `https://api.pinata.cloud/data/pinList?status=pinned&pageLimit=${PAGE}&pageOffset=${offset}`
    const { rows } = (await getJson(fetch, url, headers)) as { rows: { ipfs_pin_hash: string }[] }
    if (rows.length === 0) return cids
    cids.push(...rows.map((row) => row.ipfs_pin_hash))
  }
}

export async function listChainContentUris(fetch: Fetch, collection: string, apiKey: string): Promise<ContentUri[]> {
  const api = 'https://toncenter.com/api/v3/nft'
  const headers = { 'X-Api-Key': apiKey }
  const { nft_collections: [info] } = (await getJson(fetch, `${api}/collections?collection_address=${collection}`, headers)) as {
    nft_collections: { collection_content?: { uri?: string } }[]
  }
  if (!info) throw new Error(`collection ${collection} not found`)
  const uris: ContentUri[] = [{ index: 'collection', uri: info.collection_content?.uri ?? '' }]
  for (let offset = 0; ; offset += PAGE) {
    const url = `${api}/items?collection_address=${collection}&limit=${PAGE}&offset=${offset}`
    const { nft_items: items } = (await getJson(fetch, url, headers)) as {
      nft_items: { index: string, content?: { uri?: string } }[]
    }
    if (items.length === 0) return uris
    uris.push(...items.map((item) => ({ index: item.index, uri: item.content?.uri ?? '' })))
  }
}

export async function pinCid(fetch: Fetch, api: string, cid: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${api}/api/v0/pin/add?arg=${cid}&recursive=true`, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
      const { Pins: pins } = (await response.json()) as { Pins?: string[] }
      if (!pins?.length) throw new Error('node answered without Pins')
      return
    } catch (error) {
      if (attempt === PIN_ATTEMPTS) throw error
    }
  }
}

// `path` is a CID, or a CID plus a path inside it.
export async function imageUriOf(fetch: Fetch, api: string, path: string): Promise<string | undefined> {
  const response = await fetch(`${api}/api/v0/cat?arg=${encodeURIComponent(path)}`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`cat ${response.status} ${await response.text()}`)
  const { image } = (await response.json()) as { image?: unknown }
  return typeof image === 'string' ? image : undefined
}

async function forEachLimit<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item)
  }))
}

export async function rescue(deps: {
  fetch: Fetch
  api: string
  pinata?: Record<string, string>
  collection: string
  toncenterKey: string
  log: (line: string) => void
}): Promise<RescueReport> {
  const { fetch, api, log } = deps
  const report: RescueReport = {
    chain: { total: 0, pinned: 0, failed: [], cids: [] },
    other: { total: 0, pinned: 0, failed: [] },
    notOnIpfs: [],
  }
  const seen = new Set<string>()
  const pinned = new Set<string>()

  async function pinChain(uris: ContentUri[]): Promise<void> {
    const todo: { cid: string, index: string }[] = []
    for (const { index, uri } of uris) {
      const cid = rootCid(uri)
      if (!cid) report.notOnIpfs.push({ index, uri })
      else if (!seen.has(cid)) {
        seen.add(cid)
        todo.push({ cid, index })
      }
    }
    await forEachLimit(todo, async ({ cid, index }) => {
      try {
        await pinCid(fetch, api, cid)
        pinned.add(cid)
      } catch (error) {
        report.chain.failed.push({ cid, index, error: String(error) })
      }
    })
    log(`chain: ${pinned.size}/${seen.size} pinned`)
  }

  const contents = await listChainContentUris(fetch, deps.collection, deps.toncenterKey)
  log(`chain: ${contents.length - 1} items`)
  await pinChain(contents)

  const images: ContentUri[] = []
  await forEachLimit(contents, async ({ index, uri }) => {
    const cid = rootCid(uri)
    if (!cid || !pinned.has(cid)) return
    try {
      images.push({ index, uri: (await imageUriOf(fetch, api, ipfsPath(uri)!)) ?? '' })
    } catch (error) {
      report.chain.failed.push({ cid, index, error: `image unknown: ${error}` })
    }
  })
  await pinChain(images)
  report.chain.cids = [...seen]
  report.chain.total = seen.size
  report.chain.pinned = pinned.size

  if (deps.pinata) {
    const others = [...new Set(await listPinataCids(fetch, deps.pinata))].filter((cid) => !seen.has(cid))
    report.other.total = others.length
    await forEachLimit(others, async (cid) => {
      try {
        await pinCid(fetch, api, cid)
        report.other.pinned++
      } catch (error) {
        report.other.failed.push({ cid, error: String(error) })
      }
    })
    log(`other: ${report.other.pinned}/${report.other.total} pinned`)
  }
  return report
}
