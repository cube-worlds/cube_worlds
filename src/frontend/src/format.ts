// Lives here rather than in WalletScreen so that PassScan and HeroTab can
// format an address without statically importing a TON Connect screen — that
// import is what used to pull the whole wallet stack into the entry chunk.
// TON Connect reports `0:<hex>`, the server stores the friendly form (EQ… or
// UQ…). Compares workchain + hash, ignoring the bounceable tag and the CRC.
export function sameWallet(raw: string, friendly: string): boolean {
  try {
    const bytes = atob(friendly.replace(/-/g, '+').replace(/_/g, '/'))
    const [workchain, hash] = raw.split(':')
    const hex = Array.from(bytes.slice(2, 34), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    return (Number(workchain) & 0xFF) === bytes.charCodeAt(1) && hex === hash.toLowerCase()
  } catch {
    return false
  }
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}
