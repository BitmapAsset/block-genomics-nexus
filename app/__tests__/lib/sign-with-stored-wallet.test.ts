// signWithStoredWallet signs with the wallet saved in the bg_wallet session.
// UniSat (or no session) keeps the plain unisat.signMessage(message) call; Xverse
// and Magic Eden sign BIP-322 with the saved ordinals address. Wallets are mocks;
// no real wallet and no real keys are used.
jest.mock('sats-connect', () => ({
  AddressPurpose: { Ordinals: 'ordinals', Payment: 'payment' },
  MessageSigningProtocols: { ECDSA: 'ECDSA', BIP322: 'BIP322' },
  BitcoinNetworkType: { Mainnet: 'Mainnet' },
  getAddress: jest.fn(),
  signMessage: jest.fn(),
}));

import { signMessage as satsSignMessage } from 'sats-connect';
import { signWithStoredWallet } from '@/lib/wallet-utils';

const ORDINALS = 'bc1pordinalsaddrxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';

const store = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};
Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true });

function connect(type: string | null, address = ORDINALS) {
  store.clear();
  if (type) store.set('bg_wallet', JSON.stringify({ type, address }));
}
function setWindow(win: Record<string, unknown>) {
  (global as unknown as { window?: unknown }).window = win;
}

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  (global as unknown as { window?: unknown }).window = undefined;
  store.clear();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('signWithStoredWallet', () => {
  it('UniSat connected: the old call, signMessage(message) with no type argument', async () => {
    connect('unisat');
    const signMessage = jest.fn().mockResolvedValue('unisat-sig');
    setWindow({ unisat: { signMessage } });
    await expect(signWithStoredWallet('challenge')).resolves.toBe('unisat-sig');
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(signMessage.mock.calls[0]).toEqual(['challenge']);
  });

  it('no stored session but UniSat present: unchanged UniSat call', async () => {
    connect(null);
    const signMessage = jest.fn().mockResolvedValue('unisat-sig');
    setWindow({ unisat: { signMessage } });
    await expect(signWithStoredWallet('challenge')).resolves.toBe('unisat-sig');
    expect(signMessage.mock.calls[0]).toEqual(['challenge']);
  });

  it('no wallet at all: returns an empty signature, as the old code did', async () => {
    connect(null);
    setWindow({});
    await expect(signWithStoredWallet('challenge')).resolves.toBe('');
  });

  it('Xverse connected: BIP-322 signMessage on the connected ordinals address, UniSat never asked', async () => {
    connect('xverse');
    const request = jest.fn().mockResolvedValue({ result: { signature: 'xverse-bip322' } });
    const unisatSign = jest.fn().mockResolvedValue('wrong-wallet');
    setWindow({ BitcoinProvider: { request }, unisat: { signMessage: unisatSign } });
    await expect(signWithStoredWallet('challenge')).resolves.toBe('xverse-bip322');
    expect(request).toHaveBeenCalledWith('signMessage', {
      address: ORDINALS,
      message: 'challenge',
      protocol: 'BIP322',
    });
    expect(unisatSign).not.toHaveBeenCalled();
  });

  it('Xverse connected, user declines: the error surfaces, no empty signature is sent', async () => {
    connect('xverse');
    const request = jest.fn().mockRejectedValue(new Error('User rejected the request.'));
    setWindow({ BitcoinProvider: { request } });
    await expect(signWithStoredWallet('challenge')).rejects.toThrow(/rejected/);
  });

  it('Xverse connected without a stored address: asks to reconnect instead of signing with another key', async () => {
    store.clear();
    store.set('bg_wallet', JSON.stringify({ type: 'xverse' }));
    setWindow({ BitcoinProvider: { request: jest.fn() } });
    await expect(signWithStoredWallet('challenge')).rejects.toThrow(/requires an address/);
  });

  it('Magic Eden connected: sats-connect signMessage with BIP-322 and the connected address', async () => {
    connect('magiceden');
    const bitcoin = { isMagicEden: true };
    setWindow({ magicEden: { bitcoin } });
    (satsSignMessage as jest.Mock).mockImplementation(async (opts: {
      payload: { address: string; message: string; protocol: string; network: { type: string } };
      onFinish: (s: string) => void;
    }) => {
      expect(opts.payload.address).toBe(ORDINALS);
      expect(opts.payload.message).toBe('challenge');
      expect(opts.payload.protocol).toBe('BIP322');
      opts.onFinish('me-bip322');
    });
    await expect(signWithStoredWallet('challenge')).resolves.toBe('me-bip322');
  });
});
