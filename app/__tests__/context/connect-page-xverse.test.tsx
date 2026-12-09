/**
 * @jest-environment jsdom
 */

/**
 * The /connect page (AuthContext) shares GlobalWalletContext as the single wallet
 * state source of truth and connects Xverse through connectXverse() from
 * wallet-utils, the same call as the site header. It detects late-injected
 * providers, keeps the ordinals address connectXverse returns, never calls
 * BitcoinProvider.connect() itself, and ends hung provider calls in an error
 * after CONNECT_TIMEOUT_MS instead of an endless connecting state.
 */

// sats-connect ships ESM that ts-jest does not transform; wallet-utils only
// needs its enums here (same stub as wallet-utils.test.ts).
jest.mock('sats-connect', () => ({
  AddressPurpose: { Ordinals: 'ordinals', Payment: 'payment' },
  MessageSigningProtocols: { ECDSA: 'ECDSA', BIP322: 'BIP322' },
  BitcoinNetworkType: { Mainnet: 'Mainnet' },
  getAddress: jest.fn(),
  signMessage: jest.fn(),
}));

const mockConnectXverse = jest.fn();
jest.mock('@/lib/wallet-utils', () => ({
  ...jest.requireActual('@/lib/wallet-utils'),
  connectXverse: (...args: unknown[]) => mockConnectXverse(...args),
}));

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import {
  CONNECT_TIMEOUT_MS,
  GlobalWalletProvider,
  RECONNECT_DETECT_WAIT_MS,
  useGlobalWallet,
} from '@/context/GlobalWalletContext';

const ORDINALS = 'bc1pconnectpageordinals0000000000000000000000000000000000000';
const PAYMENT = '3ConnectPagePaymentAddr000000000000';

function installXverse() {
  const connect = jest.fn(async () => ({
    addresses: [
      { purpose: 'payment', address: PAYMENT },
      { purpose: 'ordinals', address: ORDINALS },
    ],
  }));
  const request = jest.fn();
  (window as unknown as { BitcoinProvider: unknown }).BitcoinProvider = { connect, request };
  return { connect, request };
}

function renderAuth() {
  const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
  return renderHook(() => useAuth(), { wrapper });
}

function renderSharedContexts() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <GlobalWalletProvider>
      <AuthProvider>{children}</AuthProvider>
    </GlobalWalletProvider>
  );
  return renderHook(
    () => ({
      auth: useAuth(),
      global: useGlobalWallet(),
    }),
    { wrapper },
  );
}

beforeEach(() => {
  mockConnectXverse.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
  window.localStorage.clear();
});

it('connect("xverse") goes through connectXverse once and keeps the ordinals address it returns', async () => {
  const provider = installXverse();
  mockConnectXverse.mockResolvedValue(ORDINALS);
  const { result } = renderAuth();

  await act(async () => {
    await result.current.connect('xverse');
  });

  expect(mockConnectXverse).toHaveBeenCalledTimes(1);
  expect(provider.connect).not.toHaveBeenCalled();
  expect(result.current.error).toBeNull();
  expect(result.current.walletAddress).toBe(ORDINALS);
  expect(result.current.walletType).toBe('xverse');
  expect(result.current.isConnected).toBe(true);
});

it('connect("xverse") shows the wallet error text when connectXverse rejects, and stays disconnected', async () => {
  const provider = installXverse();
  mockConnectXverse.mockRejectedValue(new Error('User closed the wallet popup.'));
  const { result } = renderAuth();

  await act(async () => {
    await result.current.connect('xverse');
  });

  expect(mockConnectXverse).toHaveBeenCalledTimes(1);
  expect(provider.connect).not.toHaveBeenCalled();
  expect(result.current.error).toBe('User closed the wallet popup.');
  expect(result.current.isConnected).toBe(false);
  expect(result.current.isConnecting).toBe(false);
  expect(result.current.walletAddress).toBeNull();
});

it('connect("xverse") without the Xverse extension says so and never asks connectXverse', async () => {
  const { result } = renderAuth();

  await act(async () => {
    await result.current.connect('xverse');
  });

  expect(mockConnectXverse).not.toHaveBeenCalled();
  expect(result.current.error).toBe('Xverse wallet not detected.');
  expect(result.current.isConnected).toBe(false);
});

it('detects Xverse when BitcoinProvider is injected after mount (delayed retry window and load/refresh)', () => {
  jest.useFakeTimers();
  const { result } = renderSharedContexts();

  expect(result.current.auth.availableWallets).toEqual([]);
  expect(result.current.global.availableWallets).toEqual([]);

  // Inject after initial mount and past the old 500 ms single check.
  act(() => {
    jest.advanceTimersByTime(600);
  });
  installXverse();
  act(() => {
    jest.advanceTimersByTime(1000);
  });

  expect(result.current.global.availableWallets).toContain('xverse');
  expect(result.current.auth.availableWallets).toContain('xverse');

  // Even after the finite retry window ends (no endless polling), window 'load' still re-detects.
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
  act(() => {
    jest.advanceTimersByTime(5000);
    result.current.global.refreshWallets();
  });
  expect(result.current.auth.availableWallets).toEqual([]);

  installXverse();
  act(() => {
    jest.advanceTimersByTime(10_000);
  });
  expect(result.current.auth.availableWallets).toEqual([]);

  act(() => {
    window.dispatchEvent(new Event('load'));
  });
  expect(result.current.auth.availableWallets).toContain('xverse');
  expect(result.current.global.availableWallets).toContain('xverse');
});

it('/connect (useAuth) and header (useGlobalWallet) share one wallet connection in both directions', async () => {
  installXverse();
  mockConnectXverse.mockResolvedValue(ORDINALS);
  const { result } = renderSharedContexts();

  // Connect via /connect (useAuth) -> header (useGlobalWallet) sees it and session persists.
  await act(async () => {
    await result.current.auth.connect('xverse');
  });

  expect(result.current.auth.isConnected).toBe(true);
  expect(result.current.auth.walletAddress).toBe(ORDINALS);
  expect(result.current.global.isConnected).toBe(true);
  expect(result.current.global.walletAddress).toBe(ORDINALS);
  expect(result.current.global.walletType).toBe('xverse');
  expect(JSON.parse(window.localStorage.getItem('bg_wallet') || 'null')).toEqual({
    type: 'xverse',
    address: ORDINALS,
  });

  // Disconnect from header -> /connect disconnects too.
  act(() => {
    result.current.global.disconnect();
  });

  expect(result.current.global.isConnected).toBe(false);
  expect(result.current.auth.isConnected).toBe(false);
  expect(result.current.auth.walletAddress).toBeNull();
  expect(window.localStorage.getItem('bg_wallet')).toBeNull();

  // Connect from header (useGlobalWallet) -> /connect (useAuth) sees it immediately.
  await act(async () => {
    await result.current.global.connect('xverse');
  });

  expect(result.current.global.isConnected).toBe(true);
  expect(result.current.auth.isConnected).toBe(true);
  expect(result.current.auth.walletAddress).toBe(ORDINALS);
  expect(result.current.auth.walletType).toBe('xverse');
});

it('ends a never-resolving Xverse connect in a clear timeout error after 30 s instead of staying stuck', async () => {
  jest.useFakeTimers();
  installXverse();
  mockConnectXverse.mockReturnValue(new Promise<string>(() => {}));
  const { result } = renderSharedContexts();

  let connectPromise: Promise<void> = Promise.resolve();
  act(() => {
    connectPromise = result.current.auth.connect('xverse');
  });

  expect(result.current.auth.isConnecting).toBe(true);
  expect(result.current.global.isConnecting).toBe(true);

  await act(async () => {
    jest.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    await connectPromise;
  });

  expect(result.current.auth.isConnecting).toBe(false);
  expect(result.current.global.isConnecting).toBe(false);
  expect(result.current.auth.isConnected).toBe(false);
  expect(result.current.global.isConnected).toBe(false);
  expect(result.current.auth.walletAddress).toBeNull();
  expect(result.current.auth.error).toMatch(/did not respond in time/i);
  expect(result.current.global.error).toBe(result.current.auth.error);
  expect(window.localStorage.getItem('bg_wallet')).toBeNull();
});

it('auto-reconnect keeps a saved Xverse session when the provider is injected after mount', async () => {
  jest.useFakeTimers();
  mockConnectXverse.mockResolvedValue(ORDINALS);
  window.localStorage.setItem('bg_wallet', JSON.stringify({ type: 'xverse', address: ORDINALS }));
  const { result } = renderSharedContexts();

  // Xverse is not there at mount; it injects 800 ms later, inside RECONNECT_DETECT_WAIT_MS.
  await act(async () => {
    jest.advanceTimersByTime(800);
  });
  installXverse();
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockConnectXverse).toHaveBeenCalledTimes(1);
  expect(result.current.global.isConnected).toBe(true);
  expect(result.current.auth.walletAddress).toBe(ORDINALS);
  expect(JSON.parse(window.localStorage.getItem('bg_wallet') || 'null')).toEqual({
    type: 'xverse',
    address: ORDINALS,
  });
});

it('auto-reconnect clears a saved Xverse session only after RECONNECT_DETECT_WAIT_MS without a provider', async () => {
  jest.useFakeTimers();
  window.localStorage.setItem('bg_wallet', JSON.stringify({ type: 'xverse', address: ORDINALS }));
  const { result } = renderSharedContexts();

  await act(async () => {
    jest.advanceTimersByTime(RECONNECT_DETECT_WAIT_MS - 500);
  });
  expect(window.localStorage.getItem('bg_wallet')).not.toBeNull();

  await act(async () => {
    jest.advanceTimersByTime(1000);
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockConnectXverse).not.toHaveBeenCalled();
  expect(result.current.global.isConnected).toBe(false);
  expect(result.current.global.isConnecting).toBe(false);
  expect(window.localStorage.getItem('bg_wallet')).toBeNull();
});
