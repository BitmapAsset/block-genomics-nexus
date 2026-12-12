/**
 * Shared wallet detection, connection, and signing utilities.
 * Extracted from verify page so both GlobalWalletContext and verify page can use them.
 * Uses the official sats-connect package for Magic Eden, loaded on first use so
 * it is not part of every page's first load.
 */

import type { AddressPurpose, BitcoinNetworkType, BitcoinProvider as SatsBitcoinProvider, MessageSigningProtocols } from 'sats-connect';

/**
 * The sats-connect constants this file needs, as the strings sats-connect 4.2.1
 * publishes (@sats-connect/core 0.10.0: AddressPurpose, BitcoinNetworkType,
 * MessageSigningProtocols), so they cost no library import. Each `satisfies`
 * ties a string to the library's own value: if an upgrade changes one, tsc fails.
 */
const ADDRESS_PURPOSE_ORDINALS: string = 'ordinals' satisfies `${AddressPurpose.Ordinals}`;
const ADDRESS_PURPOSE_PAYMENT: string = 'payment' satisfies `${AddressPurpose.Payment}`;
const NETWORK_MAINNET: string = 'Mainnet' satisfies `${BitcoinNetworkType.Mainnet}`;
const SIGNING_PROTOCOL_BIP322: string = 'BIP322' satisfies `${MessageSigningProtocols.BIP322}`;

let walletLibrary: Promise<typeof import('sats-connect')> | null = null;

/** Load sats-connect (once). Called by the Magic Eden paths and when the connect modal opens. */
export function preloadWalletLibrary(): Promise<typeof import('sats-connect')> {
  if (!walletLibrary) {
    walletLibrary = import('sats-connect');
    walletLibrary.catch(() => { walletLibrary = null; });
  }
  return walletLibrary;
}

export type WalletType = 'unisat' | 'xverse' | 'leather' | 'magiceden' | 'okx';

interface WalletAddress {
  address: string;
  publicKey?: string;
  purpose?: string;
  type?: string;
}

interface ProviderResponse {
  status?: string;
  result?: { addresses?: WalletAddress[]; signature?: string } | WalletAddress[];
  error?: { message: string };
  addresses?: WalletAddress[];
}

/** Detect which wallets are installed */
export function detectWallets(): Record<WalletType, boolean> {
  if (typeof window === 'undefined') {
    return { unisat: false, xverse: false, leather: false, magiceden: false, okx: false };
  }
  return {
    unisat: !!window.unisat,
    xverse: !!window.BitcoinProvider,
    leather: !!window.LeatherProvider,
    magiceden: !!window.magicEden?.bitcoin?.isMagicEden,
    okx: !!window.okxwallet?.bitcoin,
  };
}

/** Connect to Unisat wallet — returns address */
export async function connectUnisat(): Promise<string> {
  if (!window.unisat) throw new Error('Unisat wallet not installed');
  const accounts = await window.unisat.requestAccounts();
  if (!accounts.length) throw new Error('No accounts returned');
  return accounts[0];
}

/** Detect if running inside Xverse in-app browser */
function isXverseInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  return ua.includes('xverse') || (!!window.BitcoinProvider && /android|iphone|ipad|mobile/i.test(ua));
}

/**
 * Pick the canonical Xverse address. The ORDINALS (taproot, bc1p) address is the
 * identity for this app because .bitmap inscriptions live on the ordinals address,
 * and Tier-1 on-chain ownership scans that address. connect, the refresh poll, and
 * signing must ALL resolve to this same address — otherwise BIP-322 is signed with
 * one key while the server verifies against another, which is the Xverse mobile
 * "wrong address type" signing failure.
 */
function extractXverseAddress(addrs: WalletAddress[]): string | null {
  if (!Array.isArray(addrs) || addrs.length === 0) return null;
  const ordinals = addrs.find((a) => a.purpose === ADDRESS_PURPOSE_ORDINALS);
  const payment = addrs.find((a) => a.purpose === ADDRESS_PURPOSE_PAYMENT);
  return ordinals?.address || payment?.address || addrs[0]?.address || null;
}

/** Normalize a getAddresses RpcResponse (raw provider OR sats-connect wrapper) to an address list. */
function addressesFromResponse(response: ProviderResponse): WalletAddress[] {
  const result = response?.result;
  if (Array.isArray(result)) return result;
  if (result?.addresses) return result.addresses;
  if (response?.addresses) return response.addresses;
  return [];
}

/** Connect to Xverse wallet — always uses direct provider to avoid adapter validation errors */
export async function connectXverse(): Promise<string> {
  const provider = window.BitcoinProvider;
  // JSON-RPC answers by code (sats-connect RpcErrorCode) or by message, resolved ({ error }) or thrown.
  const answerIs = (x: unknown, codes: number[], words: RegExp): boolean => {
    const o = (x && typeof x === 'object' ? x : {}) as { code?: unknown; message?: unknown };
    const msg = typeof x === 'string' ? x : typeof o.message === 'string' ? o.message : '';
    return (typeof o.code === 'number' && codes.includes(o.code)) || words.test(msg);
  };
  const ACCESS_DENIED: [number[], RegExp] = [[-32002], /access denied/i];
  const METHOD_UNKNOWN: [number[], RegExp] = [[-32601, -32001], /method not found|not supported|unknown method/i];
  let accessDenied = false;

  // Path 1: Direct provider.request (works on both mobile in-app AND desktop extension)
  if (provider?.request) {
    console.log('[Xverse] Using direct BitcoinProvider.request');
    try {
      const response = await provider.request('getAddresses', {
        purposes: [ADDRESS_PURPOSE_ORDINALS, ADDRESS_PURPOSE_PAYMENT],
        message: 'Block Genomics needs your Bitcoin address for verification.',
      }) as ProviderResponse;
      const addr = extractXverseAddress(addressesFromResponse(response));
      if (addr) return addr;
      accessDenied = answerIs(response?.error, ...ACCESS_DENIED);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (errMsg.includes('reject') || errMsg.includes('cancel')) throw e;
      console.error('[Xverse provider.request getAddresses failed]', errMsg);
      accessDenied = answerIs(e, ...ACCESS_DENIED);
    }
  }

  // Path 1b: a site this wallet has not connected to yet gets "Access denied." from getAddresses, and the
  // legacy connect() below opens an Xverse window that crashes (Xverse 2.12.1 desktop). Ask with
  // wallet_connect, the call Xverse documents for this. Only a wallet that does not know the call goes on
  // to the legacy path; the user closing or denying the window, or any other error, ends here.
  if (accessDenied && provider?.request) {
    let response: ProviderResponse | undefined;
    let unknownMethod = false;
    try {
      response = await provider.request('wallet_connect', {
        addresses: [AddressPurpose.Ordinals, AddressPurpose.Payment],
        message: 'Block Genomics needs your Bitcoin address for verification.',
      }) as ProviderResponse;
    } catch (e: unknown) {
      if (!answerIs(e, ...METHOD_UNKNOWN)) {
        const m = typeof e === 'string' ? e : (e as { message?: unknown } | null)?.message;
        throw e instanceof Error ? e : new Error(typeof m === 'string' && m ? m : 'Xverse connection failed');
      }
      unknownMethod = true;
    }
    if (!unknownMethod) {
      if (response?.error) {
        if (!answerIs(response.error, ...METHOD_UNKNOWN)) {
          throw new Error(response.error.message || 'Xverse connection failed');
        }
      } else {
        const addr = extractXverseAddress(addressesFromResponse(response as ProviderResponse));
        if (addr) return addr;
        throw new Error('Xverse returned no Bitcoin address');
      }
    }
    console.error('[Xverse wallet_connect not supported, using legacy connect]');
  }

  // Path 2: Legacy provider.connect fallback — extract the SAME canonical address
  // (ordinals/taproot preferred) so a fallback connect does not silently switch the
  // identity to the payment address.
  if (provider?.connect) {
    console.log('[Xverse] Falling back to legacy provider.connect');
    try {
      const response = await provider.connect();
      const addr = extractXverseAddress(response?.addresses || []);
      if (addr) return addr;
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (errMsg.includes('reject') || errMsg.includes('cancel')) throw e;
      console.error('[Xverse legacy connect failed]', errMsg);
    }
  }

  throw new Error('Could not connect to Xverse. Please make sure the extension is installed and unlocked.');
}

/**
 * Silently re-read the current Xverse address using the SAME canonical extractor as
 * connectXverse. Used by the account-change poll. Returns null on any error (locked,
 * permission revoked, unavailable) so the caller can ignore it. Crucially this must
 * NOT take the legacy `connect()[0]` payment address — doing so flips the stored
 * identity from the ordinals address to the payment address and breaks signing.
 */
export async function refreshXverseAddress(): Promise<string | null> {
  const provider = window.BitcoinProvider;
  if (!provider?.request) return null;
  try {
    const response = await provider.request('getAddresses', {
      purposes: [ADDRESS_PURPOSE_ORDINALS, ADDRESS_PURPOSE_PAYMENT],
    }) as ProviderResponse;
    return extractXverseAddress(addressesFromResponse(response));
  } catch {
    return null;
  }
}

/** Connect to Leather wallet — returns address */
export async function connectLeather(): Promise<string> {
  if (!window.LeatherProvider) throw new Error('Leather wallet not installed');
  const resp = await window.LeatherProvider.request('getAddresses');
  if (resp.error) throw new Error(resp.error.message);
  const addrs = resp.result?.addresses || [];
  const taproot = addrs.find((a: { type: string }) => a.type === 'p2tr');
  const addr = taproot?.address || addrs[0]?.address;
  if (!addr) throw new Error('No address returned from Leather');
  return addr;
}

/**
 * Connect to OKX Wallet. Its `okxwallet.bitcoin` provider mirrors Unisat's API
 * (requestAccounts / signMessage(msg, 'bip322-simple')), and signs with
 * whichever address type the user selected (taproot or native segwit) — both
 * verify server-side in lib/bip322.ts.
 */
export async function connectOkx(): Promise<string> {
  const provider = window.okxwallet?.bitcoin;
  if (!provider) throw new Error('OKX Wallet not installed');
  const accounts = await provider.requestAccounts();
  if (!accounts?.length) throw new Error('No accounts returned from OKX Wallet');
  return accounts[0];
}

/** Magic Eden's injected Bitcoin provider, for sats-connect's `getProvider`. */
async function getMagicEdenProvider(): Promise<SatsBitcoinProvider | undefined> {
  return window.magicEden?.bitcoin;
}

/**
 * Connect to Magic Eden Wallet through the sats-connect `getAddress` flow its
 * docs prescribe (`getProvider: () => window.magicEden.bitcoin`). Same canonical
 * address rule as Xverse: the ordinals (taproot) address, since that is where
 * .bitmap inscriptions live.
 */
export async function connectMagicEden(): Promise<string> {
  if (!window.magicEden?.bitcoin?.isMagicEden) throw new Error('Magic Eden Wallet not installed');
  const { getAddress: satsGetAddress } = await preloadWalletLibrary();
  const addresses = await new Promise<WalletAddress[]>((resolve, reject) => {
    satsGetAddress({
      getProvider: getMagicEdenProvider,
      payload: {
        purposes: [ADDRESS_PURPOSE_ORDINALS, ADDRESS_PURPOSE_PAYMENT] as Parameters<typeof satsGetAddress>[0]['payload']['purposes'],
        message: 'Block Genomics needs your Bitcoin address for verification.',
        network: { type: NETWORK_MAINNET as Parameters<typeof satsGetAddress>[0]['payload']['network']['type'] },
      },
      onFinish: (response) => resolve(response.addresses),
      onCancel: () => reject(new Error('Magic Eden connection cancelled')),
    }).catch(reject);
  });
  const addr = extractXverseAddress(addresses);
  if (!addr) throw new Error('No address returned from Magic Eden');
  return addr;
}

/** Connect to any supported wallet by type — returns address */
export async function connectWalletByType(type: WalletType): Promise<string> {
  if (type === 'unisat') return connectUnisat();
  if (type === 'xverse') return connectXverse();
  if (type === 'leather') return connectLeather();
  if (type === 'magiceden') return connectMagicEden();
  if (type === 'okx') return connectOkx();
  throw new Error('Unknown wallet type');
}

/** Sign message with wallet */
export async function signWithWallet(walletType: WalletType, message: string, address?: string): Promise<string> {
  if (walletType === 'unisat') {
    if (!window.unisat) throw new Error('Unisat not available');
    return await window.unisat.signMessage(message, 'bip322-simple');
  }
  if (walletType === 'xverse') {
    if (!address) throw new Error('Xverse signing requires an address — reconnect your wallet');
    const provider = window.BitcoinProvider;

    // Always use direct provider — Wallet class adapter causes "Error validating request".
    // The injected provider returns a raw RpcResponse ({ result } | { error }); the
    // sats-connect wrapper would add { status }. Handle both shapes.
    if (provider?.request) {
      console.log('[Xverse] Signing via direct BitcoinProvider.request');
      try {
        const resp = await provider.request('signMessage', {
          address,
          message,
          protocol: SIGNING_PROTOCOL_BIP322,
        }) as ProviderResponse;
        if (resp?.status === 'error') {
          throw new Error(resp?.error?.message || 'Xverse signing failed');
        }
        const result = resp?.result && !Array.isArray(resp.result) ? resp.result : null;
        if (result?.signature) return result.signature;
        throw new Error(resp?.error?.message || 'Xverse signing returned no signature');
      } catch (e: unknown) {
        const errMsg = e instanceof Error ? e.message : String(e);
        if (errMsg.includes('reject') || errMsg.includes('cancel')) throw e;
        console.error('[Xverse direct sign failed]', errMsg);
        throw new Error(errMsg || 'Xverse signing failed');
      }
    }

    throw new Error('Xverse provider not available — please make sure the extension is installed and unlocked');
  }
  if (walletType === 'leather') {
    if (!window.LeatherProvider) throw new Error('Leather not available');
    // Sign with the key matching the connected address so the BIP-322 signature
    // verifies against the exact ownerAddress we send the server. Taproot (bc1p)
    // → p2tr; native segwit (bc1q…) and everything else → p2wpkh. Hardcoding p2tr
    // would mismatch whenever connectLeather fell back to a non-taproot address.
    const paymentType = address?.startsWith('bc1p') ? 'p2tr' : 'p2wpkh';
    const resp = await window.LeatherProvider.request('signMessage', {
      message,
      paymentType,
    });
    if (resp.error) throw new Error(resp.error.message);
    const sig = resp.result?.signature || resp.result?.hex;
    if (!sig) throw new Error('No signature returned from Leather');
    return sig;
  }
  if (walletType === 'okx') {
    const provider = window.okxwallet?.bitcoin;
    if (!provider) throw new Error('OKX Wallet not available');
    return await provider.signMessage(message, 'bip322-simple');
  }
  if (walletType === 'magiceden') {
    if (!address) throw new Error('Magic Eden signing requires an address — reconnect your wallet');
    if (!window.magicEden?.bitcoin?.isMagicEden) throw new Error('Magic Eden Wallet not available');
    const { signMessage: satsSignMessage } = await preloadWalletLibrary();
    type SignPayload = Parameters<typeof satsSignMessage>[0]['payload'];
    return await new Promise<string>((resolve, reject) => {
      satsSignMessage({
        getProvider: getMagicEdenProvider,
        payload: {
          network: { type: NETWORK_MAINNET as SignPayload['network']['type'] },
          address,
          message,
          protocol: SIGNING_PROTOCOL_BIP322 as SignPayload['protocol'],
        },
        onFinish: (signature) => (signature ? resolve(signature) : reject(new Error('Magic Eden returned no signature'))),
        onCancel: () => reject(new Error('Magic Eden signing cancelled')),
      }).catch(reject);
    });
  }
  throw new Error('Unknown wallet');
}

/**
 * Sign `message` with the wallet saved in this browser's session (`bg_wallet`), for
 * callers that do not know which wallet the owner connected.
 *
 * - UniSat, or no saved session: window.unisat.signMessage(message) with no type
 *   argument, or '' when UniSat is not installed. Callers treat '' as "no signature"
 *   and must not send it.
 * - Xverse / Magic Eden: BIP-322 through signWithWallet with the saved (ordinals)
 *   address, the address the server verifies against.
 * - Leather / OKX: their signWithWallet path.
 *
 * A wallet error (closed window, declined request, missing extension) is thrown.
 */
export async function signWithStoredWallet(message: string): Promise<string> {
  const type = getStoredType();
  if (type && type !== 'unisat') {
    return signWithWallet(type, message, getStoredAddress() || undefined);
  }
  if (typeof window === 'undefined' || !window.unisat) return '';
  return window.unisat.signMessage(message);
}

const STORAGE_KEY = 'bg_wallet';

export interface SavedWalletSession {
  type: WalletType;
  address: string;
}

export function getSavedSession(): SavedWalletSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.type && parsed.address) return parsed as SavedWalletSession;
    return null;
  } catch {
    return null;
  }
}

export function saveSession(type: WalletType, address: string): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ type, address }));
}

export function clearSession(): void {
  localStorage.removeItem(STORAGE_KEY);
}

/** Get stored wallet address, handling both JSON and raw string formats */
export function getStoredAddress(): string {
  if (typeof window === 'undefined') return '';
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    return parsed.address || '';
  } catch {
    return raw;
  }
}

/** Get stored wallet type */
export function getStoredType(): WalletType | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed.type || null;
  } catch {
    return null;
  }
}
