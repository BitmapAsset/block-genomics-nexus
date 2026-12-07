/**
 * @jest-environment jsdom
 */

/**
 * The /connect page (AuthContext) connects Xverse through connectXverse() from
 * wallet-utils, the same call as the site header. It keeps the ordinals address
 * connectXverse returns and never calls BitcoinProvider.connect() itself: that bare
 * call, with no request, opens a broken Xverse window and would pick the payment
 * address. A wallet error reaches the page as its error text.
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

beforeEach(() => {
  mockConnectXverse.mockReset();
});

afterEach(() => {
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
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
