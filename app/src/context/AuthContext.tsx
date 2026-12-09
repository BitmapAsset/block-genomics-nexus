"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { sha256Hex } from "@/lib/client-crypto";
import {
  getHandleRegistry,
  getProfileRegistry,
  setHandleRegistry,
  setProfileRegistry,
} from "@/lib/auth-storage";
import {
  GlobalWalletProvider,
  useGlobalWallet,
  useOptionalGlobalWallet,
  type WalletType,
} from "@/context/GlobalWalletContext";

export type { WalletType };

export interface AgentProfile {
  handle: string;
  displayName: string;
  walletAddress: string;
  walletType: WalletType;
  bitmapBlock: number;
  genomeHash: string;
  avatar?: string;
  bio?: string;
  links?: { x?: string; website?: string };
  createdAt: string;
  updatedAt: string;
}

export interface BitmapBlock {
  inscriptionId: string;
  inscriptionNumber?: number;
  content?: string;
  blockHeight: number;
}

interface AuthState {
  walletAddress: string | null;
  walletType: WalletType | null;
  isConnected: boolean;
  isConnecting: boolean;
  profile: AgentProfile | null;
  availableWallets: WalletType[];
  error: string | null;
}

interface AuthContextValue extends AuthState {
  connect: (type: WalletType) => Promise<void>;
  disconnect: () => void;
  signMessage: (message: string) => Promise<string>;
  getBitmapBlocks: () => Promise<BitmapBlock[]>;
  updateProfile: (updates: Partial<AgentProfile> & { handle?: string }) => AgentProfile | null;
  deleteProfile: () => void;
  refreshProfile: () => void;
  refreshWallets: () => void;
  clearError: () => void;
  generateGenomeHash: (blockHeight: number, walletAddress: string) => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function isUnisatAvailable(): boolean {
  return typeof window !== "undefined" && !!window.unisat;
}

function findProfileByAddress(address: string): AgentProfile | null {
  const registry = getHandleRegistry();
  const profiles = getProfileRegistry<AgentProfile>();
  const entry = Object.entries(registry).find(
    ([, walletAddress]) => walletAddress === address
  );
  if (!entry) return null;
  const [handle] = entry;
  return profiles[handle] ?? null;
}

function parseBitmapHeight(content: string | undefined): number | null {
  if (!content) return null;
  const match = content.match(/^(\d+)\.bitmap$/i);
  return match ? parseInt(match[1], 10) : null;
}

function AuthProviderInner({ children }: { children: ReactNode }) {
  const {
    walletAddress,
    walletType,
    isConnected,
    isConnecting,
    availableWallets,
    error,
    connect: globalConnect,
    disconnect: globalDisconnect,
    signMessage: globalSignMessage,
    refreshWallets,
    clearError,
  } = useGlobalWallet();

  const [profile, setProfile] = useState<AgentProfile | null>(null);

  useEffect(() => {
    if (!walletAddress) {
      setProfile(null);
      return;
    }
    setProfile(findProfileByAddress(walletAddress));
  }, [walletAddress]);

  const generateGenomeHash = useCallback(
    async (blockHeight: number, address: string) => {
      return await sha256Hex(`${blockHeight}:${address.toLowerCase()}`);
    },
    []
  );

  const refreshProfile = useCallback(() => {
    if (!walletAddress) return;
    setProfile(findProfileByAddress(walletAddress));
  }, [walletAddress]);

  const connect = useCallback(
    async (type: WalletType) => {
      try {
        await globalConnect(type);
      } catch {
        // GlobalWalletContext already sets `error` and clears `isConnecting`.
        // AuthContext surfaces connection errors via `error` rather than throwing.
      }
    },
    [globalConnect]
  );

  const disconnect = useCallback(() => {
    globalDisconnect();
    setProfile(null);
  }, [globalDisconnect]);

  const signMessage = useCallback(
    async (message: string) => {
      if (!walletType || !walletAddress) {
        throw new Error("Wallet not connected");
      }
      return globalSignMessage(message);
    },
    [walletType, walletAddress, globalSignMessage]
  );

  const getBitmapBlocks = useCallback(async (): Promise<BitmapBlock[]> => {
    if (!isConnected || !walletType) return [];
    if (walletType === "unisat" && isUnisatAvailable()) {
      try {
        const result = await window.unisat!.getInscriptions(0, 100);
        return result.list
          .map((ins) => ({
            inscriptionId: ins.inscriptionId,
            inscriptionNumber: ins.inscriptionNumber,
            content: ins.content,
            blockHeight: parseBitmapHeight(ins.content),
          }))
          .filter((ins) => ins.blockHeight !== null)
          .map((ins) => ({
            ...ins,
            blockHeight: ins.blockHeight as number,
          }));
      } catch {
        return [];
      }
    }
    return [];
  }, [isConnected, walletType]);

  const updateProfile = useCallback(
    (updates: Partial<AgentProfile> & { handle?: string }) => {
      if (!walletAddress || !walletType) return null;
      const now = new Date().toISOString();
      const registry = getHandleRegistry();
      const profiles = getProfileRegistry<AgentProfile>();

      if (!profile) {
        if (!updates.handle) return null;
        const handle = updates.handle.toLowerCase();
        const existingOwner = registry[handle];
        if (existingOwner && existingOwner !== walletAddress) {
          throw new Error("Handle already claimed.");
        }
        const created: AgentProfile = {
          handle,
          displayName: updates.displayName || handle,
          walletAddress,
          walletType,
          bitmapBlock: updates.bitmapBlock ?? 0,
          genomeHash: updates.genomeHash || "",
          avatar: updates.avatar,
          bio: updates.bio,
          links: updates.links,
          createdAt: now,
          updatedAt: now,
        };
        profiles[handle] = created;
        registry[handle] = walletAddress;
        setProfileRegistry(profiles);
        setHandleRegistry(registry);
        setProfile(created);
        return created;
      }

      const updated: AgentProfile = {
        ...profile,
        ...updates,
        handle: profile.handle,
        walletAddress: profile.walletAddress,
        walletType: profile.walletType,
        updatedAt: now,
      };
      profiles[updated.handle] = updated;
      setProfileRegistry(profiles);
      setProfile(updated);
      return updated;
    },
    [walletAddress, walletType, profile]
  );

  const deleteProfile = useCallback(() => {
    if (!profile) return;
    const registry = getHandleRegistry();
    const profiles = getProfileRegistry<AgentProfile>();
    delete registry[profile.handle];
    delete profiles[profile.handle];
    setHandleRegistry(registry);
    setProfileRegistry(profiles);
    setProfile(null);
  }, [profile]);

  const value = useMemo<AuthContextValue>(
    () => ({
      walletAddress,
      walletType,
      isConnected,
      isConnecting,
      profile,
      availableWallets,
      error,
      connect,
      disconnect,
      signMessage,
      getBitmapBlocks,
      updateProfile,
      deleteProfile,
      refreshProfile,
      refreshWallets,
      clearError,
      generateGenomeHash,
    }),
    [
      walletAddress,
      walletType,
      isConnected,
      isConnecting,
      profile,
      availableWallets,
      error,
      connect,
      disconnect,
      signMessage,
      getBitmapBlocks,
      updateProfile,
      deleteProfile,
      refreshProfile,
      refreshWallets,
      clearError,
      generateGenomeHash,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const existingGlobalWallet = useOptionalGlobalWallet();
  if (!existingGlobalWallet) {
    return (
      <GlobalWalletProvider>
        <AuthProviderInner>{children}</AuthProviderInner>
      </GlobalWalletProvider>
    );
  }
  return <AuthProviderInner>{children}</AuthProviderInner>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
