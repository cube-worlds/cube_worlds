import type { SetWalletResponse } from '../api'
import { useTonConnectUI } from '@tonconnect/ui-react'
import { useCallback, useEffect, useRef } from 'react'
import { setWallet, walletNonce } from '../api'

// Cryptographic wallet binding (TON Connect ton_proof):
// nonce → setConnectRequestParameters({ tonProof }) → wallet modal → the
// wallet signs the proof → POST /api/auth/set-wallet verifies and binds.
export function useWalletBind(
  onBound: (address: string) => void,
  onError?: (result: SetWalletResponse) => void,
) {
  const [tonConnectUI] = useTonConnectUI()
  const onBoundRef = useRef(onBound)
  onBoundRef.current = onBound
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  // True from CONNECT until the wallet answers, so a proofless connect is an
  // error there but a restored session (never has a proof) is not.
  const pending = useRef(false)

  useEffect(() => {
    const unsubscribe = tonConnectUI.onStatusChange((wallet) => {
      if (!wallet) return
      const wasPending = pending.current
      pending.current = false
      const tonProof = wallet.connectItems?.tonProof
      const { account } = wallet
      if (!tonProof || !('proof' in tonProof) || !account.publicKey || !account.walletStateInit) {
        if (wasPending) onErrorRef.current?.({ error: 'Wallet did not sign a proof' })
        return
      }
      void setWallet({
        address: account.address,
        publicKey: account.publicKey,
        walletStateInit: account.walletStateInit,
        proof: tonProof.proof,
      })
        .then((result) => {
          if (!result.error && result.wallet) onBoundRef.current(result.wallet)
          else onErrorRef.current?.(result)
        })
        .catch(() => onErrorRef.current?.({ error: 'Network error' }))
    })
    return unsubscribe
  }, [tonConnectUI])

  const bindWallet = useCallback(async () => {
    // Each rebind needs a fresh nonce, and the proof is only produced during
    // connect — drop any stale session first.
    // A restore finishing under an open modal would close it with no proof.
    await tonConnectUI.connectionRestored
    if (tonConnectUI.connected) await tonConnectUI.disconnect()
    tonConnectUI.setConnectRequestParameters({ state: 'loading' })
    try {
      const nonce = await walletNonce()
      if (nonce.error || !nonce.payload) throw new Error(nonce.error)
      tonConnectUI.setConnectRequestParameters({
        state: 'ready',
        value: { tonProof: nonce.payload },
      })
      pending.current = true
      await tonConnectUI.openModal()
    } catch {
      tonConnectUI.setConnectRequestParameters(null)
      onErrorRef.current?.({ error: 'Could not start wallet connect' })
    }
  }, [tonConnectUI])

  return { bindWallet, tonConnectUI }
}
