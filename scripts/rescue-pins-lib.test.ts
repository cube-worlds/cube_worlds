/* eslint-disable test/no-import-node-test */
import type { Fetch } from './rescue-pins-lib'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listPinataCids, rescue, rootCid } from './rescue-pins-lib'

const PINATA = { pinata_api_key: 'k', pinata_secret_api_key: 's' }

function reply(body: unknown, status = 200) {
  return { ok: status === 200, status, text: async () => String(body), json: async () => body }
}

// A fake chain + node + Pinata. `files` maps content CID → its JSON.
function world(options: { uris: string[], files?: Record<string, unknown>, pinata?: string[], broken?: string[] }) {
  const urls: string[] = []
  const fetch: Fetch = async (raw) => {
    urls.push(raw)
    const url = new URL(raw)
    const arg = url.searchParams.get('arg') ?? ''
    const first = Number(url.searchParams.get('offset') ?? url.searchParams.get('pageOffset') ?? 0) === 0
    switch (url.pathname) {
      case '/api/v3/nft/collections':
        return reply({ nft_collections: [{ collection_content: { uri: 'https://getgems/meta.json' } }] })
      case '/api/v3/nft/items':
        return reply({ nft_items: first ? options.uris.map((uri, i) => ({ index: String(i), content: { uri } })) : [] })
      case '/data/pinList':
        return reply({ rows: first ? (options.pinata ?? []).map((cid) => ({ ipfs_pin_hash: cid })) : [] })
      case '/api/v0/pin/add':
        return options.broken?.includes(arg) ? reply('not found', 500) : reply({ Pins: [arg] })
      case '/api/v0/cat':
        return reply(options.files?.[arg] ?? {})
      default:
        throw new Error(`unexpected ${raw}`)
    }
  }
  const pins = () => urls.filter((url) => url.includes('/pin/add')).map((url) => new URL(url).searchParams.get('arg'))
  const run = (pinata?: Record<string, string>) =>
    rescue({ fetch, api: 'http://node:5001', collection: 'EQC', toncenterKey: 't', pinata, log: () => {} })
  return { urls, pins, run }
}

const COLLECTION = { index: 'collection', uri: 'https://getgems/meta.json' }

test('rootCid strips paths, gateways and queries', () => {
  assert.equal(rootCid('ipfs://QmA'), 'QmA')
  assert.equal(rootCid('ipfs://QmA/meta.json'), 'QmA')
  assert.equal(rootCid('https://ipfs.io/ipfs/QmA?x=1'), 'QmA')
  assert.equal(rootCid('https://example.com/a.json'), null)
  assert.equal(rootCid(''), null)
})

test('listPinataCids reads past the first page', async () => {
  const pages = [1000, 3, 0]
  const offsets: (string | null)[] = []
  const cids = await listPinataCids(async (url) => {
    offsets.push(new URL(url).searchParams.get('pageOffset'))
    const page = offsets.length
    return reply({ rows: Array.from({ length: pages.shift()! }, (_, i) => ({ ipfs_pin_hash: `Qm${page}-${i}` })) })
  }, PINATA)
  assert.equal(new Set(cids).size, 1003)
  assert.deepEqual(offsets, ['0', '1000', '2000'])
})

test('rescue pins content first, then its image, then pinata-only cids', async () => {
  const w = world({
    uris: ['ipfs://QmA/meta.json'],
    files: { 'QmA/meta.json': { image: 'ipfs://QmImg' } },
    pinata: ['QmImg', 'QmOld'],
  })
  const report = await w.run(PINATA)
  assert.deepEqual(w.pins(), ['QmA', 'QmImg', 'QmOld'])
  assert.deepEqual(report.chain, { total: 2, pinned: 2, failed: [], cids: ['QmA', 'QmImg'] })
  assert.deepEqual(report.other, { total: 1, pinned: 1, failed: [] })
})

test('rescue reports a non-IPFS content uri and keeps going', async () => {
  const w = world({ uris: ['https://example.com/a.json', 'ipfs://QmB'], files: { QmB: { image: 'ipfs://QmImg' } } })
  const report = await w.run()
  assert.deepEqual(report.notOnIpfs, [COLLECTION, { index: '0', uri: 'https://example.com/a.json' }])
  assert.deepEqual(w.pins(), ['QmB', 'QmImg'])
})

test('rescue reports an item whose json has no image', async () => {
  const report = await world({ uris: ['ipfs://QmA'] }).run()
  assert.deepEqual(report.notOnIpfs, [COLLECTION, { index: '0', uri: '' }])
  assert.equal(report.chain.pinned, 1)
})

test('rescue records a chain cid that fails all 3 attempts', async () => {
  const w = world({ uris: ['ipfs://QmBad'], broken: ['QmBad'] })
  const report = await w.run()
  assert.deepEqual(report.chain.failed, [{ cid: 'QmBad', index: '0', error: 'Error: 500 not found' }])
  assert.equal(w.pins().length, 3)
})

test('rescue skips the pinata group when no pinata headers are given', async () => {
  const w = world({ uris: ['ipfs://QmA'], pinata: ['QmOld'] })
  await w.run()
  assert.ok(!w.urls.some((url) => url.includes('api.pinata.cloud')))
})
