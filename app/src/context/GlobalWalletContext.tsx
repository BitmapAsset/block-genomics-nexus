"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { TierResolution } from "@/lib/tier-resolver";
import type { BlockProfileHandle } from "@/lib/public-handle";
import {
  type WalletType,
  detectWallets,
  connectUnisat,
  connectXverse,
  connectLeather,
  connectMagicEden,
  connectOkx,
  refreshXverseAddress,
  signWithWallet,
  getSavedSession,
  saveSession,
  clearSession,
} from "@/lib/wallet-utils";
import type {
  EncryptionKeypair,
  EncryptedMessage,
  DecryptedMessage,
} from "@/lib/e2e-crypto";

export type { WalletType };

// The encryption code (e2e-crypto with its curve and hash libraries, and
// e2e-register) loads on first use, so it is not part of every page's first load.
type E2ECrypto = typeof import("@/lib/e2e-crypto");
const loadE2ECrypto = (): Promise<E2ECrypto> => import("@/lib/e2e-crypto");
const loadE2ERegister = () => import("@/lib/e2e-register");

/**
 * Wipe the derived keypair now, synchronously. A keypair exists only after
 * e2e-crypto has loaded (e2eSetup sets the module ref first), so an empty module
 * ref means there is nothing to wipe.
 */
function wipeKeysNow(mod: { current: E2ECrypto | null }, keypair: { current: EncryptionKeypair | null }) {
  if (keypair.current && mod.current) mod.current.wipeKeypair(keypair.current);
  keypair.current = null;
}

export interface UserProfile {
  handle: string;
  displayName: string;
  walletAddress: string;
  anchorBlock: number;
  genomeHash: string;
  bio?: string;
  tier?: number;
  createdAt?: string;
  /** `User.verified`: the wallet proved itself through auth/verify. A record alone is not this. */
  verified?: boolean;
  /** Handles claimed on this wallet's blocks (My Bitmaps' claim sets these, not `handle`). */
  blockProfiles?: BlockProfileHandle[];
}

interface GlobalWalletState {
  isConnected: boolean;
  isConnecting: boolean;
  walletAddress: string | null;
  walletType: WalletType | null;
  profile: UserProfile | null;
  availableWallets: WalletType[];
  error: string | null;
  tierResolution: TierResolution | null;
}

export const CONNECT_TIMEOUT_MS = 30_000;

const WALLET_DETECT_DELAYS_MS = [100, 300, 750, 1500, 3000] as const;

const WALLET_LABELS: Record<WalletType, string> = {
  unisat: "Unisat",
  xverse: "Xverse",
  leather: "Leather",
  magiceden: "Magic Eden",
  okx: "OKX Wallet",
};

const NOT_DETECTED_MESSAGE: Record<WalletType, string> = {
  unisat: "Unisat wallet not detected.",
  xverse: "Xverse wallet not detected.",
  leather: "Leather wallet not detected.",
  magiceden: "Magic Eden Wallet not installed",
  okx: "OKX Wallet not installed",
};

function getAvailableWallets(): WalletType[] {
  const detected = detectWallets();
  return (Object.entries(detected) as [WalletType, boolean][])
    .filter(([, v]) => v)
    .map(([k]) => k);
}

/** Max wait for an extension that injects its provider after page load (auto-reconnect only). */
export const RECONNECT_DETECT_WAIT_MS = 3_000;

/**
 * Resolves true as soon as the wallet's provider is present, false after `ms`.
 * Xverse injects window.BitcoinProvider after page load; failing the saved-session
 * reconnect at mount would clear a valid session on every reload.
 */
function waitForWallet(type: WalletType, ms: number): Promise<boolean> {
  if (detectWallets()[type]) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (detectWallets()[type]) return resolve(true);
      if (Date.now() - started >= ms) return resolve(false);
      setTimeout(tick, 100);
    };
    setTimeout(tick, 100);
  });
}

function sameWalletList(a: WalletType[], b: WalletType[]): boolean {
  return a.length === b.length && a.every((w, i) => w === b[i]);
}

function invokeWalletConnector(type: WalletType): Promise<string> {
  if (type === "unisat") return connectUnisat();
  if (type === "xverse") return connectXverse();
  if (type === "leather") return connectLeather();
  if (type === "magiceden") return connectMagicEden();
  if (type === "okx") return connectOkx();
  return Promise.reject(new Error("Unknown wallet type"));
}

function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
  activeTimers: Set<ReturnType<typeof setTimeout>>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      reject(new Error(message));
    }, ms);
    activeTimers.add(timer);
    promise.then(
      (value) => {
        clearTimeout(timer);
        activeTimers.delete(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        activeTimers.delete(timer);
        reject(err);
      },
    );
  });
}

interface GlobalWalletContextValue extends GlobalWalletState {
  connect: (type: WalletType) => Promise<void>;
  disconnect: () => void;
  signMessage: (msg: string) => Promise<string>;
  refreshProfile: () => Promise<void>;
  refreshWallets: () => void;
  clearError: () => void;
  // E2E Encryption
  e2eReady: boolean;
  /** Why the last key setup did not complete (shown to the user), or null. */
  e2eError: string | null;
  e2eSetup: () => Promise<boolean>;
  e2eEncrypt: (text: string, recipientIdentifier: string) => Promise<EncryptedMessage | null>;
  e2eDecrypt: (msg: EncryptedMessage) => Promise<DecryptedMessage | null>;
  tierResolution: TierResolution | null;
  resolveTier: (force?: boolean) => Promise<void>;
}

const GlobalWalletContext = createContext<GlobalWalletContextValue | undefined>(undefined);

async function fetchProfileByWallet(address: string): Promise<UserProfile | null> {
  try {
    const resp = await fetch(`/api/v1/users/by-wallet/${address}`);
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data.success || !data.data) return null;
    const u = data.data;
    return {
      handle: u.handle,
      displayName: u.displayName || u.handle,
      walletAddress: u.walletAddress,
      anchorBlock: u.anchorBlock || 0,
      genomeHash: u.genomeHash || '',
      bio: u.bio,
      tier: u.tier,
      createdAt: u.createdAt,
      verified: u.verified === true,
      blockProfiles: Array.isArray(u.blockProfiles)
        ? u.blockProfiles
            .filter((p: { blockHeight?: unknown; handle?: unknown }) => Number.isInteger(p?.blockHeight) && typeof p?.handle === "string")
            .map((p: BlockProfileHandle) => ({ blockHeight: p.blockHeight, handle: p.handle }))
        : [],
    };
  } catch {
    return null;
  }
}

export function GlobalWalletProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GlobalWalletState>({
    isConnected: false,
    isConnecting: false,
    walletAddress: null,
    walletType: null,
    profile: null,
    availableWallets: [],
    error: null,
    tierResolution: null,
  });

  const mountedRef = useRef(true);
  const connectAttemptRef = useRef(0);
  const activeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    const timers = activeTimersRef.current;
    return () => {
      mountedRef.current = false;
      connectAttemptRef.current += 1;
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const refreshWallets = useCallback(() => {
    const available = getAvailableWallets();
    setState(prev =>
      sameWalletList(prev.availableWallets, available)
        ? prev
        : { ...prev, availableWallets: available },
    );
  }, []);

  // Detect available wallets + listen for account changes
  useEffect(() => {
    let unisatBound = false;

    // Listen for Unisat account switching (native event)
    const handleAccountsChanged = async (...args: unknown[]) => {
      const accounts = args[0] as string[];
      if (!accounts?.length) return;
      const newAddr = accounts[0];
      setState(prev => {
        if (prev.walletAddress === newAddr) return prev;
        return { ...prev, walletAddress: newAddr, profile: null };
      });
      const profile = await fetchProfileByWallet(newAddr);
      if (!mountedRef.current) return;
      saveSession('unisat', newAddr);
      setState(prev => ({
        ...prev,
        isConnected: true,
        walletAddress: newAddr,
        profile,
      }));
    };

    const check = () => {
      refreshWallets();
      if (!unisatBound && typeof window !== 'undefined' && window.unisat) {
        try {
          window.unisat.on('accountsChanged', handleAccountsChanged);
          unisatBound = true;
        } catch {}
      }
    };

    check();
    const detectTimers = WALLET_DETECT_DELAYS_MS.map((delay) => setTimeout(check, delay));
    const hasWindow = typeof window !== 'undefined';
    if (hasWindow) {
      window.addEventListener('load', check);
    }

    // Poll for address changes (Xverse has no account events). Every 5 seconds,
    // check whether the extension's current address differs from our state.
    // Leather is NOT polled: its getAddresses is a connection request that
    // re-opens the approval prompt on every call, and Leather's docs say not to
    // call it to test whether a user is still connected
    // (leather.gitbook.io/developers/methods/getaddresses, checked 2026-10-18).
    // A Leather account switch is picked up on the next explicit connect.
    const pollInterval = setInterval(async () => {
      // Use a ref-like approach: read current state via setState callback
      setState(prev => {
        if (!prev.isConnected || !prev.walletType || !prev.walletAddress) return prev;
        // Fire async check outside setState
        (async () => {
          try {
            let currentAddr: string | null = null;
            if (prev.walletType === 'unisat' && window.unisat) {
              const accts = await window.unisat.getAccounts();
              currentAddr = accts?.[0] || null;
            } else if (prev.walletType === 'xverse' && window.BitcoinProvider) {
              // Xverse: silently re-read the SAME canonical (ordinals/taproot) address
              // as connect. Must NOT use legacy connect()[0] (the payment address) —
              // that flips the identity and breaks BIP-322 signing.
              currentAddr = await refreshXverseAddress();
            } else if (prev.walletType === 'okx' && window.okxwallet?.bitcoin) {
              const accts = await window.okxwallet.bitcoin.getAccounts();
              currentAddr = accts?.[0] || null;
            }
            if (currentAddr && currentAddr !== prev.walletAddress) {
              // Address changed! Update everything
              const profile = await fetchProfileByWallet(currentAddr);
              if (!mountedRef.current) return;
              saveSession(prev.walletType!, currentAddr);
              setState(p => ({
                ...p,
                walletAddress: currentAddr!,
                profile,
              }));
            }
          } catch {
            // Extension unavailable or locked — ignore
          }
        })();
        return prev; // Don't change state synchronously
      });
    }, 5000);

    return () => {
      detectTimers.forEach((timer) => clearTimeout(timer));
      if (hasWindow) {
        window.removeEventListener('load', check);
      }
      clearInterval(pollInterval);
      if (typeof window !== 'undefined' && window.unisat) {
        try { window.unisat.removeListener('accountsChanged', handleAccountsChanged); } catch {}
      }
    };
  }, [refreshWallets]);

  // Auto-reconnect from saved session
  useEffect(() => {
    const saved = getSavedSession();
    if (!saved) return;
    let cancelled = false;
    const attemptId = ++connectAttemptRef.current;

    (async () => {
      setState(prev => ({ ...prev, isConnecting: true }));
      try {
        // Always get the LIVE address from the extension (not the saved one)
        // This ensures if user switched accounts while the tab was closed, we pick up the new one.
        // Exception: Magic Eden has no silent address read (sats-connect getAddress opens
        // its approval popup), so reuse the saved address while the extension is present
        // rather than prompting on every page load. Signing still proves the key.
        let address: string;
        if (saved.type === 'magiceden') {
          if (!window.magicEden?.bitcoin?.isMagicEden) throw new Error('Magic Eden not available');
          address = saved.address;
        } else {
          if (!(await waitForWallet(saved.type, RECONNECT_DETECT_WAIT_MS))) {
            throw new Error(NOT_DETECTED_MESSAGE[saved.type]);
          }
          const timeoutMessage = `${WALLET_LABELS[saved.type]} did not respond in time. Check the extension for an open prompt or unlock it, then try again.`;
          address = await raceWithTimeout(
            invokeWalletConnector(saved.type),
            CONNECT_TIMEOUT_MS,
            timeoutMessage,
            activeTimersRef.current,
          );
        }
        if (cancelled || !mountedRef.current || connectAttemptRef.current !== attemptId) return;
        if (address !== saved.address) {
          // User switched wallets since last session — use the new address
          saveSession(saved.type, address);
        }
        const profile = await fetchProfileByWallet(address);
        if (cancelled || !mountedRef.current || connectAttemptRef.current !== attemptId) return;
        setState(prev => ({
          ...prev,
          isConnected: true,
          isConnecting: false,
          walletAddress: address,
          walletType: saved.type,
          profile,
        }));
      } catch {
        if (cancelled || !mountedRef.current || connectAttemptRef.current !== attemptId) return;
        // Extension not available — clear session, don't trust stale data
        clearSession();
        setState(prev => ({
          ...prev,
          isConnected: false,
          isConnecting: false,
          walletAddress: null,
          walletType: null,
          profile: null,
        }));
      }
    })();

    return () => { cancelled = true; };
  }, []);

  const connect = useCallback(async (type: WalletType) => {
    const attemptId = ++connectAttemptRef.current;
    refreshWallets();
    // Clear any stale state from previous wallet connection
    setState(prev => ({ ...prev, isConnecting: true, error: null, profile: null }));
    wipeKeysNow(e2eModRef, keypairRef);
    setE2eReady(false);
    pubKeyCacheRef.current.clear();
    try {
      if (!detectWallets()[type]) {
        throw new Error(NOT_DETECTED_MESSAGE[type]);
      }
      const timeoutMessage = `${WALLET_LABELS[type]} did not respond in time. Check the extension for an open prompt or unlock it, then try again.`;
      const address = await raceWithTimeout(
        invokeWalletConnector(type),
        CONNECT_TIMEOUT_MS,
        timeoutMessage,
        activeTimersRef.current,
      );
      if (!mountedRef.current || connectAttemptRef.current !== attemptId) return;
      saveSession(type, address);
      const profile = await fetchProfileByWallet(address);
      if (!mountedRef.current || connectAttemptRef.current !== attemptId) return;
      setState(prev => ({
        ...prev,
        isConnected: true,
        isConnecting: false,
        walletAddress: address,
        walletType: type,
        profile,
        error: null,
      }));
    } catch (err) {
      if (mountedRef.current && connectAttemptRef.current === attemptId) {
        const message = err instanceof Error ? err.message : 'Failed to connect';
        setState(prev => ({ ...prev, isConnecting: false, error: message }));
      }
      throw err;
    }
  }, [refreshWallets]);

  const disconnect = useCallback(() => {
    connectAttemptRef.current += 1;
    clearSession();
    // Wipe E2E keys from memory
    wipeKeysNow(e2eModRef, keypairRef);
    setE2eReady(false);
    pubKeyCacheRef.current.clear();
    setState(prev => ({
      ...prev,
      isConnected: false,
      isConnecting: false,
      walletAddress: null,
      walletType: null,
      profile: null,
      error: null,
    }));
  }, []);

  const signMessageFn = useCallback(async (msg: string) => {
    if (!state.walletType) throw new Error('No wallet connected');
    return signWithWallet(state.walletType, msg, state.walletAddress || undefined);
  }, [state.walletType, state.walletAddress]);

  const refreshProfile = useCallback(async () => {
    if (!state.walletAddress) return;
    const profile = await fetchProfileByWallet(state.walletAddress);
    setState(prev => ({ ...prev, profile }));
  }, [state.walletAddress]);

  const clearError = useCallback(() => {
    setState(prev => ({ ...prev, error: null }));
  }, []);

  // ═══ Tier Resolution ═══
  const resolveTierFn = useCallback(async (force = false) => {
    const addr = state.walletAddress;
    if (!addr) return;
    try {
      const res = await fetch('/api/v1/tier/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ walletAddress: addr, force }),
      });
      if (!res.ok) return;
      const json = await res.json();
      if (json.success && json.data) {
        setState(prev => ({ ...prev, tierResolution: json.data as TierResolution }));
      }
    } catch {
      // silently fail
    }
  }, [state.walletAddress]);

  // No auto-resolve on connect: /tier/resolve needs a verified session for the
  // wallet (it used to rescan, and rewrite, whatever wallet a connect named), and
  // a connect holds none, so the call could only ever be refused.

  // ═══ E2E Encryption ═══
  const [e2eReady, setE2eReady] = useState(false);
  const [e2eError, setE2eError] = useState<string | null>(null);
  const keypairRef = useRef<EncryptionKeypair | null>(null);
  const e2eModRef = useRef<E2ECrypto | null>(null);
  const pubKeyCacheRef = useRef<Map<string, string>>(new Map());

  const e2eSetup = useCallback(async (): Promise<boolean> => {
    if (!state.walletType || !state.walletAddress) return false;
    try {
      // Both modules load before the signature prompt, so nothing is loaded
      // between deriving the keypair and registering it.
      const [e2e, { registerEncryptionKey }] = await Promise.all([loadE2ECrypto(), loadE2ERegister()]);
      e2eModRef.current = e2e;
      const sig = await signWithWallet(state.walletType, e2e.getDerivationMessage(), state.walletAddress || undefined);
      if (!sig) return false;
      const kp = e2e.deriveEncryptionKeypair(sig);
      keypairRef.current = kp;
      const pubHex = e2e.exportPublicKey(kp);
      // Register on the server with a bound, one-time signature. The local
      // keypair still decrypts what was sent to it; a failed registration is
      // reported, not hidden: others cannot encrypt to this wallet until it
      // succeeds.
      const walletType = state.walletType;
      const walletAddress = state.walletAddress;
      const reg = await registerEncryptionKey({
        walletAddress,
        encryptionPubKey: pubHex,
        signMessage: (m: string) => signWithWallet(walletType, m, walletAddress),
      });
      setE2eReady(true);
      if (!reg.ok) {
        setE2eError(`Encryption key not registered: ${reg.error}`);
        return false;
      }
      setE2eError(null);
      return true;
    } catch (err) {
      // A setup that did not finish keeps no keypair.
      wipeKeysNow(e2eModRef, keypairRef);
      setE2eReady(false);
      setE2eError(err instanceof Error ? err.message : 'Encryption setup failed');
      return false;
    }
  }, [state.walletType, state.walletAddress]);

  const fetchRecipientPubKey = useCallback(async (id: string): Promise<string | null> => {
    const cached = pubKeyCacheRef.current.get(id.toLowerCase());
    if (cached) return cached;
    try {
      const isAddr = id.startsWith('bc1') || id.startsWith('1') || id.startsWith('3');
      const res = await fetch(`/api/v1/encryption?${isAddr ? 'wallet' : 'handle'}=${encodeURIComponent(id.toLowerCase())}`);
      if (!res.ok) return null;
      const json = await res.json();
      const pk = json.data?.encryptionPubKey;
      if (!pk) return null;
      const { isValidPublicKey } = await loadE2ECrypto();
      if (!isValidPublicKey(pk)) return null;
      pubKeyCacheRef.current.set(id.toLowerCase(), pk);
      return pk;
    } catch { return null; }
  }, []);

  const e2eEncrypt = useCallback(async (text: string, recipientId: string): Promise<EncryptedMessage | null> => {
    if (!keypairRef.current) return null;
    const rpk = await fetchRecipientPubKey(recipientId);
    if (!rpk) return null;
    try {
      const { encryptMessage } = await loadE2ECrypto();
      // The keypair may have been wiped while the recipient key was fetched.
      if (!keypairRef.current) return null;
      return await encryptMessage(text, keypairRef.current, rpk);
    }
    catch { return null; }
  }, [fetchRecipientPubKey]);

  const e2eDecrypt = useCallback(async (msg: EncryptedMessage): Promise<DecryptedMessage | null> => {
    if (!keypairRef.current) return null;
    try {
      const { decryptMessage } = await loadE2ECrypto();
      if (!keypairRef.current) return null;
      return await decryptMessage(msg, keypairRef.current);
    }
    catch { return null; }
  }, []);

  const value = useMemo<GlobalWalletContextValue>(
    () => ({
      ...state,
      connect,
      disconnect,
      signMessage: signMessageFn,
      refreshProfile,
      refreshWallets,
      clearError,
      e2eReady,
      e2eError,
      e2eSetup,
      e2eEncrypt,
      e2eDecrypt,
      tierResolution: state.tierResolution,
      resolveTier: resolveTierFn,
    }),
    [state, connect, disconnect, signMessageFn, refreshProfile, refreshWallets, clearError, e2eReady, e2eError, e2eSetup, e2eEncrypt, e2eDecrypt, resolveTierFn]
  );

  return (
    <GlobalWalletContext.Provider value={value}>
      {children}
    </GlobalWalletContext.Provider>
  );
}

export function useOptionalGlobalWallet(): GlobalWalletContextValue | undefined {
  return useContext(GlobalWalletContext);
}

export function useGlobalWallet(): GlobalWalletContextValue {
  const context = useContext(GlobalWalletContext);
  if (!context) {
    throw new Error("useGlobalWallet must be used within a GlobalWalletProvider");
  }
  return context;
}
