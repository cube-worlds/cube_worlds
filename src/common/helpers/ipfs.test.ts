/* eslint-disable test/no-import-node-test */
import type { IPFSClientDependencies } from '#root/common/helpers/ipfs'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { buildIPFSClient } from '#root/common/helpers/ipfs'

interface FakeResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
  json: () => Promise<unknown>
  arrayBuffer?: () => Promise<ArrayBuffer>
}

interface FetchCall {
  url: string
  init?: { method?: string, headers?: Record<string, string>, body?: unknown }
}

function okJSON(body: unknown): FakeResponse {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  }
}

function fail(status: number, message: string): FakeResponse {
  return {
    ok: false,
    status,
    text: async () => message,
    json: async () => ({ error: message }),
  }
}

function okBytes(bytes: number[]): FakeResponse {
  return {
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({}),
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  }
}

interface Harness {
  calls: FetchCall[]
  responses: FakeResponse[]
  savedImages: { username: string, filename: string, buffer: Buffer }[]
  savedJsons: { adminIndex: number, username: string, json: object }[]
}

function makeClient(overrides: Partial<IPFSClientDependencies> = {}, responses: FakeResponse[] = []) {
  const h: Harness = {
    calls: [],
    responses: [...responses],
    savedImages: [],
    savedJsons: [],
  }

  const deps: IPFSClientDependencies = {
    fetch: async (url, init) => {
      h.calls.push({ url, init })
      const next = h.responses.shift()
      if (!next) throw new Error(`No more fake responses queued for ${url}`)
      return next
    },
    readFile: async () => { throw new Error('unexpected readFile') },
    apiUrl: () => 'http://node:5001',
    saveImage: (username, filename, buffer) => {
      h.savedImages.push({ username, filename, buffer })
      return `/tmp/${username}/${filename}`
    },
    saveJSON: (adminIndex, username, json) => {
      h.savedJsons.push({ adminIndex, username, json })
      return `/tmp/${username}/${username}_${adminIndex}.json`
    },
    ...overrides,
  }

  return { client: buildIPFSClient(deps), h }
}

const PNG = [0x89, 0x50, 0x4E, 0x47]
const ADD_URL = 'http://node:5001/api/v0/add?pin=true&cid-version=0'

test('pinImageURLToIPFS fetches bytes, saves locally, adds to the node and returns Hash', async () => {
  const { client, h } = makeClient({}, [
    okBytes(PNG),
    okJSON({ Name: 'alice_0.png', Hash: 'QmIMG', Size: '4' }),
  ])

  const hash = await client.pinImageURLToIPFS(0, 'alice', 'https://cdn.example.com/path/avatar.png')

  assert.equal(hash, 'QmIMG')
  assert.equal(h.savedImages[0].filename, 'alice_0.png')
  assert.deepEqual([...h.savedImages[0].buffer], PNG)
  assert.equal(h.calls[0].url, 'https://cdn.example.com/path/avatar.png')
  assert.equal(h.calls[1].url, ADD_URL)
  assert.equal(h.calls[1].init?.method, 'POST')
})

test('pinImageURLToIPFS reads a generated draft from its local path', async () => {
  const paths: string[] = []
  const { client, h } = makeClient({
    readFile: async (filePath) => {
      paths.push(filePath)
      return Buffer.from(PNG)
    },
  }, [okJSON({ Hash: 'QmIMG' })])

  const hash = await client.pinImageURLToIPFS(0, 'alice', '/usr/src/data/alice/alice_0.png')

  assert.equal(hash, 'QmIMG')
  assert.deepEqual(paths, ['/usr/src/data/alice/alice_0.png'])
  assert.deepEqual(h.calls.map((call) => call.url), [ADD_URL], 'a path is never fetched')
  assert.equal(h.savedImages[0].filename, 'alice_0.png')
})

test('pinImageURLToIPFS refuses an error answer and a non-image, uploading nothing', async () => {
  const missing = makeClient({}, [fail(404, 'nope')])
  await assert.rejects(missing.client.pinImageURLToIPFS(0, 'a', 'https://x/y.png'), /answered 404/)
  const html = makeClient({ readFile: async () => Buffer.from('<html>') })
  await assert.rejects(html.client.pinImageURLToIPFS(0, 'a', '/data/a.png'), /is not an image/)
  assert.equal(missing.h.calls.length, 1)
  assert.equal(html.h.calls.length, 0)
})

test('pinJSONToIPFS saves to disk, adds the JSON bytes and returns Hash', async () => {
  const meta = { name: 'Citizen #1', attributes: [{ k: 'v' }] }
  const { client, h } = makeClient({}, [okJSON({ Hash: 'QmJSON' })])

  assert.equal(await client.pinJSONToIPFS(7, 'bob', meta), 'QmJSON')
  assert.deepEqual(h.savedJsons, [{ adminIndex: 7, username: 'bob', json: meta }])
  assert.equal(h.calls[0].url, ADD_URL)
  const body = (h.calls[0].init?.body as { getBuffer: () => Buffer }).getBuffer().toString()
  assert.ok(body.includes('filename="bob_7.json"'))
  assert.ok(body.includes(JSON.stringify(meta)))
})

test('add throws with status and body when the node answers non-OK', async () => {
  const { client } = makeClient({}, [fail(500, 'boom')])
  await assert.rejects(client.pinJSONToIPFS(0, 'alice', {}), /IPFS node add failed: 500 boom/)
})

test('add throws when the node answers 200 without a Hash', async () => {
  const { client } = makeClient({}, [okJSON({})])
  await assert.rejects(client.pinJSONToIPFS(0, 'alice', {}), /IPFS node returned no Hash/)
})

test('add names the node when it is unreachable', async () => {
  const { client } = makeClient({
    fetch: async () => { throw new Error('connect ECONNREFUSED') },
  })
  await assert.rejects(
    client.pinJSONToIPFS(0, 'alice', {}),
    /IPFS node http:\/\/node:5001 unreachable: connect ECONNREFUSED/,
  )
})
