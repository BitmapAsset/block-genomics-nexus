/**
 * @jest-environment jsdom
 */

/**
 * GuardianHoldPrompt on the no-guardian card: shows "Set it up from the world"
 * only when the connected wallet holds this block (matching `isHolderWallet`);
 * connected non-holders, unclaimed blocks, and disconnected visitors see the
 * connect prompt instead.
 */

import { fireEvent, render, screen } from '@testing-library/react';

const HOLDER = 'bc1pexampleholder0000000000000000000000008978';
const OTHER = 'bc1pexampleotherwallet00000000000000000000001b2c';
const HEIGHT = 720143;

const mockWallet: { isConnected: boolean; walletAddress: string | null } = { isConnected: false, walletAddress: null };
const mockOpenWalletModal = jest.fn();

jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => mockWallet }));
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }));
jest.mock('@/lib/open-wallet-modal', () => ({ openWalletModal: (...a: unknown[]) => mockOpenWalletModal(...a) }));

import { GuardianHoldPrompt } from '@/app/(site)/block/[height]/guardian-action';

function connect(walletAddress: string | null) {
  mockWallet.isConnected = walletAddress !== null;
  mockWallet.walletAddress = walletAddress;
}

beforeEach(() => {
  connect(null);
  mockOpenWalletModal.mockReset();
});

describe('GuardianHoldPrompt', () => {
  const claimedOwner = { onChainOwner: HOLDER, registeredOwner: HOLDER };

  it('disconnected visitor: shows connect prompt and hides setup link', () => {
    render(<GuardianHoldPrompt height={HEIGHT} owner={claimedOwner} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    const btn = screen.getByTestId('guardian-connect');
    expect(btn.textContent).toContain('Hold this block? Connect your wallet');
    fireEvent.click(btn);
    expect(mockOpenWalletModal).toHaveBeenCalledTimes(1);
  });

  it('connected non-holder: hides setup link and keeps connect prompt', () => {
    connect(OTHER);
    render(<GuardianHoldPrompt height={HEIGHT} owner={claimedOwner} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    expect(screen.queryByText('Set it up from the world')).toBeNull();
    expect(screen.getByTestId('guardian-connect').textContent).toContain('Hold this block? Connect your wallet');
  });

  it('connected holder (on-chain owner): shows "Set it up from the world" to /world/<height>', () => {
    connect(HOLDER);
    render(<GuardianHoldPrompt height={HEIGHT} owner={claimedOwner} />);
    expect(screen.queryByTestId('guardian-connect')).toBeNull();
    const link = screen.getByTestId('guardian-setup');
    expect(link.textContent).toBe('Set it up from the world');
    expect(link.getAttribute('href')).toBe(`/world/${HEIGHT}`);
  });

  // The holder rule needs a live on-chain owner: a database record alone never unlocks holder controls.
  it('record-only owner (onChainOwner is null): hides setup link', () => {
    connect(HOLDER);
    render(<GuardianHoldPrompt height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: HOLDER }} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    expect(screen.getByTestId('guardian-connect')).toBeTruthy();
  });

  it('stale registered owner when onChainOwner is another address: hides setup link', () => {
    connect(OTHER);
    render(<GuardianHoldPrompt height={HEIGHT} owner={{ onChainOwner: HOLDER, registeredOwner: OTHER }} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    expect(screen.getByTestId('guardian-connect')).toBeTruthy();
  });

  it('unclaimed block or omitted owner with a connected wallet: hides setup link', () => {
    connect(HOLDER);
    const { rerender } = render(<GuardianHoldPrompt height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    expect(screen.getByTestId('guardian-connect')).toBeTruthy();

    rerender(<GuardianHoldPrompt height={HEIGHT} />);
    expect(screen.queryByTestId('guardian-setup')).toBeNull();
    expect(screen.getByTestId('guardian-connect')).toBeTruthy();
  });
});
