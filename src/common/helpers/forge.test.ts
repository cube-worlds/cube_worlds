/* eslint-disable test/no-import-node-test */
import type Anthropic from '@anthropic-ai/sdk'
import type { ForgeDependencies } from '#root/common/helpers/forge'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'
import { buildForge, STYLE } from '#root/common/helpers/forge'

const SOURCE = Buffer.from('source photo')
const BRIEF = { instruction: 'A person waving on a beach.', description: 'A traveller sets out at dawn.' }

function message(text: string, stop_reason = 'end_turn'): Anthropic.Message {
  return { content: [{ type: 'text', text }], stop_reason } as Anthropic.Message
}

function makeForge(options: { message?: Anthropic.Message, response?: () => Response } = {}) {
  const messages: Anthropic.MessageCreateParamsNonStreaming[] = []
  const requests: { url: string, init: RequestInit }[] = []
  const deps: ForgeDependencies = {
    createMessage: async (params) => {
      messages.push(params)
      return options.message ?? message(JSON.stringify(BRIEF))
    },
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init! })
      return options.response?.()
        ?? Response.json({ data: [{ b64_json: Buffer.from('painted').toString('base64') }] })
    },
    textModel: () => 'text-model',
    imageModel: () => 'image-model',
    imageApiKey: () => 'secret-key',
    normalize: async image => Buffer.from(`normalized ${image}`),
  }
  return { forge: () => buildForge(deps)({ source: SOURCE, name: 'Ann "the" Cube' }), messages, requests }
}

test('the brief is written from the photo and drives the repaint', async () => {
  const { forge, messages, requests } = makeForge()
  const result = await forge()

  const base64 = SOURCE.toString('base64')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].model, 'text-model')
  assert.equal(messages[0].output_config?.format?.type, 'json_schema')
  assert.equal(messages[0].thinking?.type, 'adaptive')
  assert.deepEqual(messages[0].messages, [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64 } },
      { type: 'text', text: 'Display name: "Ann \\"the\\" Cube"' },
    ],
  }])

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/images')
  assert.equal(requests[0].init.method, 'POST')
  assert.equal(new Headers(requests[0].init.headers).get('authorization'), 'Bearer secret-key')
  assert.deepEqual(JSON.parse(String(requests[0].init.body)), {
    model: 'image-model',
    prompt: `${STYLE} ${BRIEF.instruction}`,
    aspect_ratio: '1:1',
    output_format: 'png',
    input_references: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${base64}` } }],
  })

  assert.equal(result.image.toString(), 'normalized painted')
  assert.equal(result.description, BRIEF.description)
})

for (const stop_reason of ['refusal', 'max_tokens', 'schema_enforcement_failed']) {
  test(`${stop_reason} throws before any image is requested`, async () => {
    const { forge, requests } = makeForge({ message: message(JSON.stringify(BRIEF), stop_reason) })
    await assert.rejects(forge(), new RegExp(stop_reason))
    assert.equal(requests.length, 0)
  })
}

test('an unparseable or empty brief throws before any image is requested', async () => {
  for (const text of [
    'not json',
    'null',
    '{}',
    JSON.stringify({ ...BRIEF, instruction: '  ' }),
    JSON.stringify({ ...BRIEF, description: '' }),
  ]) {
    const { forge, requests } = makeForge({ message: message(text) })
    await assert.rejects(forge(), Error, text)
    assert.equal(requests.length, 0, text)
  }
})

test('a 402 from the image service throws with the status and not the key', async () => {
  const { forge } = makeForge({ response: () => new Response('Insufficient credits', { status: 402 }) })
  await assert.rejects(forge(), (error: Error) => {
    assert.equal(error.message, 'Image service 402: Insufficient credits')
    return true
  })
})

test('a response without b64_json throws', async () => {
  for (const body of [{}, { data: [] }, { data: [{ url: 'https://example.com/a.png' }] }]) {
    const { forge } = makeForge({ response: () => Response.json(body) })
    await assert.rejects(forge(), /no image/i)
  }
})

test('a description over 500 characters is cut to 500', async () => {
  const { forge } = makeForge({ message: message(JSON.stringify({ ...BRIEF, description: 'a'.repeat(501) })) })
  assert.equal((await forge()).description, 'a'.repeat(500))
})
