/**
 * @jest-environment jsdom
 */

/**
 * End-to-end client tests for /connect (ConnectPage + AuthProvider) and the site
 * header (WalletConnect + GlobalWalletProvider) using the real connectXverse()
 * flow (getAddresses -> -32002 Access denied -> wallet_connect).
 */

// sats-connect ships ESM that ts-jest does not transform; wallet-utils only
// needs its enums here.
jest.mock('sats-connect', () => ({
  AddressPurpose: { Ordinals: 'ordinals', Payment: 'payment' },
  MessageSigningProtocols: { ECDSA: 'ECDSA', BIP322: 'BIP322' },
  BitcoinNetworkType: { Mainnet: 'Mainnet' },
  getAddress: jest.fn(),
  signMessage: jest.fn(),
}));

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockNextLink({
    href,
    children,
    ...props
  }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
    href: string;
    children: ReactNode;
  }) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  },
}));

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import ConnectPage from '@/app/(site)/connect/page';
import WalletConnect from '@/components/auth/WalletConnect';
import { AuthProvider } from '@/context/AuthContext';
import { CONNECT_TIMEOUT_MS, GlobalWalletProvider } from '@/context/GlobalWalletContext';
import { xverseBrowserLink } from '@/lib/mobile-wallet-links';

const ORDINALS = 'bc1pconnectpageordinals0000000000000000000000000000000000000';
const PAYMENT = 'bc1qconnectpagepayment00000000000000000000000';
const ADDRS = [
  { address: PAYMENT, purpose: 'payment', addressType: 'p2wpkh' },
  { address: ORDINALS, purpose: 'ordinals', addressType: 'p2tr' },
];
const ACCESS_DENIED = { jsonrpc: '2.0', id: '1', error: { code: -32002, message: 'Access denied.' } };
const USER_CLOSED = { jsonrpc: '2.0', id: '2', error: { code: -32000, message: 'User closed the wallet popup.' } };
const CONNECTED = { jsonrpc: '2.0', id: '3', result: { id: 'c1', walletType: 'software', addresses: ADDRS } };

function installXverseProvider(requestImpl: (method: string) => Promise<unknown>) {
  const request = jest.fn(requestImpl);
  const connect = jest.fn(async () => ({ addresses: ADDRS }));
  (window as unknown as { BitcoinProvider: unknown }).BitcoinProvider = { request, connect };
  return { request, connect };
}

function renderConnectWithHeader() {
  return render(
    <GlobalWalletProvider>
      <AuthProvider>
        <header data-testid="site-header">
          <WalletConnect />
        </header>
        <main data-testid="connect-page">
          <ConnectPage />
        </main>
      </AuthProvider>
    </GlobalWalletProvider>,
  );
}

async function flushMicrotasks() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  mockPush.mockReset();
  mockReplace.mockReset();
  window.localStorage.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  delete (window as unknown as { BitcoinProvider?: unknown }).BitcoinProvider;
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
  jest.restoreAllMocks();
});

it('detects late-injected Xverse in both the header modal and /connect when the modal opens', () => {
  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');
  const page = screen.getByTestId('connect-page');

  expect(within(page).getByText(/Install a wallet to continue/i)).not.toBeNull();

  installXverseProvider(async () => CONNECTED);

  act(() => {
    fireEvent.click(within(header).getByRole('button', { name: 'Connect' }));
  });

  const dialog = screen.getByRole('dialog', { name: 'Connect Wallet' });
  const xverseModalBtn = within(dialog).getByRole('button', { name: /Xverse/i });
  expect(xverseModalBtn.textContent).toContain('Detected');
  expect(within(page).queryByText(/Install a wallet to continue/i)).toBeNull();
  expect(within(page).getByRole('button', { name: /Xverse/i })).not.toBeNull();
});

it('connecting Xverse in the header modal advances /connect and shows the address in the header', async () => {
  const { request, connect } = installXverseProvider(async (method) => {
    if (method === 'getAddresses') return ACCESS_DENIED;
    if (method === 'wallet_connect') return CONNECTED;
    return {};
  });

  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');
  const page = screen.getByTestId('connect-page');

  act(() => {
    fireEvent.click(within(header).getByRole('button', { name: 'Connect' }));
  });
  const dialog = screen.getByRole('dialog', { name: 'Connect Wallet' });

  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: /Xverse/i }));
    await flushMicrotasks();
  });

  expect(request.mock.calls.map((c) => c[0])).toEqual(['getAddresses', 'wallet_connect']);
  expect(connect).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog', { name: 'Connect Wallet' })).toBeNull();
  expect(within(header).queryByRole('button', { name: 'Connect' })).toBeNull();
  expect(within(header).getByRole('button', { name: /bc1pco…0000/ })).not.toBeNull();
  expect(within(page).getByText('Choose your anchor block')).not.toBeNull();
  expect(JSON.parse(window.localStorage.getItem('bg_wallet') || 'null')).toEqual({
    type: 'xverse',
    address: ORDINALS,
  });
});

it('connecting Xverse on /connect updates the header to the connected address', async () => {
  installXverseProvider(async (method) => {
    if (method === 'getAddresses') return ACCESS_DENIED;
    if (method === 'wallet_connect') return CONNECTED;
    return {};
  });

  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');
  const page = screen.getByTestId('connect-page');

  expect(within(header).getByRole('button', { name: 'Connect' })).not.toBeNull();

  await act(async () => {
    fireEvent.click(within(page).getByRole('button', { name: /Xverse/i }));
    await flushMicrotasks();
  });

  expect(within(page).getByText('Choose your anchor block')).not.toBeNull();
  expect(within(header).queryByRole('button', { name: 'Connect' })).toBeNull();
  expect(within(header).getByRole('button', { name: /bc1pco…0000/ })).not.toBeNull();
  expect(JSON.parse(window.localStorage.getItem('bg_wallet') || 'null')).toEqual({
    type: 'xverse',
    address: ORDINALS,
  });
});

it('ends a hung wallet_connect call in a clear timeout error after 30 s with Retry, not an endless Connecting…', async () => {
  jest.useFakeTimers();
  const { request, connect } = installXverseProvider((method) => {
    if (method === 'getAddresses') return Promise.resolve(ACCESS_DENIED);
    return new Promise(() => {});
  });

  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');

  act(() => {
    fireEvent.click(within(header).getByRole('button', { name: 'Connect' }));
  });
  const dialog = screen.getByRole('dialog', { name: 'Connect Wallet' });

  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: /Xverse/i }));
    await flushMicrotasks();
  });

  expect(request.mock.calls.map((c) => c[0])).toEqual(['getAddresses', 'wallet_connect']);
  expect(connect).not.toHaveBeenCalled();
  const connectingBtn = within(header).getByRole('button', { name: 'Connecting…' }) as HTMLButtonElement;
  expect(connectingBtn.disabled).toBe(true);

  await act(async () => {
    jest.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    await flushMicrotasks();
  });

  const connectBtn = within(header).getByRole('button', { name: 'Connect' }) as HTMLButtonElement;
  expect(connectBtn.disabled).toBe(false);
  expect(within(header).queryByRole('button', { name: 'Connecting…' })).toBeNull();
  expect(within(dialog).getByText(/did not respond in time/i)).not.toBeNull();
  const retryBtn = within(dialog).getByRole('button', { name: 'Retry connection' }) as HTMLButtonElement;
  expect(retryBtn.disabled).toBe(false);
  expect(window.localStorage.getItem('bg_wallet')).toBeNull();
});

it('deny path in the header modal shows "User closed the wallet popup." and Retry, and retrying connects', async () => {
  let walletConnectAnswer: unknown = USER_CLOSED;
  installXverseProvider(async (method) => {
    if (method === 'getAddresses') return ACCESS_DENIED;
    if (method === 'wallet_connect') return walletConnectAnswer;
    return {};
  });

  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');
  const page = screen.getByTestId('connect-page');

  act(() => {
    fireEvent.click(within(header).getByRole('button', { name: 'Connect' }));
  });
  const dialog = screen.getByRole('dialog', { name: 'Connect Wallet' });

  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: /Xverse/i }));
    await flushMicrotasks();
  });

  expect(within(dialog).getByText('User closed the wallet popup.')).not.toBeNull();
  const retryBtn = within(dialog).getByRole('button', { name: 'Retry connection' }) as HTMLButtonElement;
  expect(retryBtn.disabled).toBe(false);
  expect(within(header).getByRole('button', { name: 'Connect' })).not.toBeNull();

  walletConnectAnswer = CONNECTED;
  await act(async () => {
    fireEvent.click(retryBtn);
    await flushMicrotasks();
  });

  expect(screen.queryByRole('dialog', { name: 'Connect Wallet' })).toBeNull();
  expect(within(header).getByRole('button', { name: /bc1pco…0000/ })).not.toBeNull();
  expect(within(page).getByText('Choose your anchor block')).not.toBeNull();
});

it('deny path on /connect shows "User closed the wallet popup." and Retry, and retrying updates both /connect and header', async () => {
  let walletConnectAnswer: unknown = USER_CLOSED;
  installXverseProvider(async (method) => {
    if (method === 'getAddresses') return ACCESS_DENIED;
    if (method === 'wallet_connect') return walletConnectAnswer;
    return {};
  });

  renderConnectWithHeader();
  const header = screen.getByTestId('site-header');
  const page = screen.getByTestId('connect-page');

  await act(async () => {
    fireEvent.click(within(page).getByRole('button', { name: /Xverse/i }));
    await flushMicrotasks();
  });

  expect(within(page).getByText('User closed the wallet popup.')).not.toBeNull();
  const retryBtn = within(page).getByRole('button', { name: 'Retry' }) as HTMLButtonElement;
  expect(retryBtn.disabled).toBe(false);

  walletConnectAnswer = CONNECTED;
  await act(async () => {
    fireEvent.click(retryBtn);
    await flushMicrotasks();
  });

  expect(within(page).getByText('Choose your anchor block')).not.toBeNull();
  expect(within(header).getByRole('button', { name: /bc1pco…0000/ })).not.toBeNull();
});

describe('/connect mobile wallet guidance', () => {
  const MOBILE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const DESKTOP_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

  it('shows "Open in Xverse" with the encoded current URL on a mobile browser when no wallet is detected', () => {
    jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(MOBILE_UA);
    window.history.pushState({}, '', '/connect?ref=mobile');

    renderConnectWithHeader();
    const page = screen.getByTestId('connect-page');

    expect(
      within(page).getByRole('heading', { name: 'On a phone, open this page in your wallet app' }),
    ).not.toBeNull();
    const xverseLink = within(page).getByRole('link', { name: 'Open in Xverse' });
    expect(xverseLink.getAttribute('href')).toBe(xverseBrowserLink(window.location.href));
    expect(within(page).getByText(/Using UniSat or OKX\?/i)).not.toBeNull();
    expect(within(page).getByText(/Install a wallet to continue/i)).not.toBeNull();
  });

  it('does not show "Open in Xverse" on a desktop browser when no wallet is detected', () => {
    jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(DESKTOP_UA);

    renderConnectWithHeader();
    const page = screen.getByTestId('connect-page');

    expect(within(page).queryByRole('link', { name: 'Open in Xverse' })).toBeNull();
    expect(
      within(page).queryByRole('heading', { name: 'On a phone, open this page in your wallet app' }),
    ).toBeNull();
    expect(within(page).getByText(/Install a wallet to continue/i)).not.toBeNull();
  });

  it('hides "Open in Xverse" on a mobile browser when a wallet is detected', () => {
    jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(MOBILE_UA);
    installXverseProvider(async () => CONNECTED);

    renderConnectWithHeader();
    const page = screen.getByTestId('connect-page');

    expect(within(page).queryByRole('link', { name: 'Open in Xverse' })).toBeNull();
    expect(within(page).getByRole('button', { name: /Xverse/i })).not.toBeNull();
  });
});
