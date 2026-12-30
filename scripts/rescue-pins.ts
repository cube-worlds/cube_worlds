// One-off: pin every on-chain CID (then every other Pinata pin) on our kubo node.
// Open the tunnel first: ssh -p 666 -N -L 5001:127.0.0.1:5001 deploy@5.223.75.86
// Then: TONCENTER_API_KEY=… [PINATA_API_KEY=… PINATA_API_SECRET=…] npx tsx scripts/rescue-pins.ts
// Re-runnable: an already pinned CID returns at once. JSON report on stdout, progress on stderr.
import process from 'node:process'
import { rescue } from './rescue-pins-lib'

const {
  IPFS_API_URL = 'http://127.0.0.1:5001',
  COLLECTION_ADDRESS = 'EQB39CGp65rFLHqWW2jiob_1Xp74Sm6kqmMQWDIxQSRPPLcY',
  TONCENTER_API_KEY,
  PINATA_API_KEY,
  PINATA_API_SECRET,
} = process.env
if (!TONCENTER_API_KEY) throw new Error('TONCENTER_API_KEY is required')

const report = await rescue({
  fetch,
  api: IPFS_API_URL,
  collection: COLLECTION_ADDRESS,
  toncenterKey: TONCENTER_API_KEY,
  pinata: PINATA_API_KEY && PINATA_API_SECRET
    ? { pinata_api_key: PINATA_API_KEY, pinata_secret_api_key: PINATA_API_SECRET }
    : undefined,
  log: (line) => console.error(line),
})
console.log(JSON.stringify(report, null, 2))
console.error(`chain: ${report.chain.pinned}/${report.chain.total} pinned, ${report.chain.failed.length} failed`)
console.error(`other: ${report.other.pinned}/${report.other.total} pinned, ${report.other.failed.length} failed`)
console.error(`not on IPFS: ${report.notOnIpfs.map(({ index }) => index).join(', ') || 'none'}`)

// The collection's own metadata lives on getgems, not IPFS: listed, but not a failure.
if (report.chain.failed.length > 0 || report.notOnIpfs.some(({ index }) => index !== 'collection')) {
  process.exitCode = 1
}
