/**
 * @jest-environment jsdom
 */

/**
 * Round 2 of the Doors UI review, one describe per item. Each test fails on
 * 0b6fd0cd's client.ts + doors-section.tsx and passes after (checked in a
 * scratch copy, see doorui1214/DONE.md). Answers are built from the server's
 * own code (doors-ui-fixtures.ts). Copy is written out here, not imported, so
 * the same file runs against the old component.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockWallet: { isConnected: boolean; walletAddress: string | null; signMessage: jest.Mock } = {
  isConnected: false,
  walletAddress: null,
  signMessage: jest.fn(),
};
jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => mockWallet }));
jest.mock('@/lib/open-wallet-modal', () => ({ openWalletModal: () => undefined }));
jest.mock('@/lib/block-event-core', () => {
  const { TextEncoder, TextDecoder } = jest.requireActual('util');
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  return jest.requireActual('@/lib/block-event-core');
});

import DoorsSection from '@/app/(site)/block/[height]/doors-section';
import {
  FAKE_OWNER,
  FAKE_STRANGER,
  HEIGHT,
  TOKEN,
  challengeData,
  createData,
  deferred,
  doorPath,
  doorRecord,
  fail,
  installFetch,
  listData,
  listPath,
  logRoute,
  DENY_REASON,
  ok,
  openData,
  visitLog,
  type Reply,
} from './doors-ui-fixtures';

const OWNER = { onChainOwner: FAKE_OWNER, registeredOwner: FAKE_OWNER };
const OTHER_HEIGHT = 720144;

let net: ReturnType<typeof installFetch>;

beforeEach(() => {
  mockWallet.isConnected = false;
  mockWallet.walletAddress = null;
  mockWallet.signMessage = jest.fn(async (m: string) => `SIGNED(${m.length})`);
  window.history.replaceState({}, '', `/block/${HEIGHT}?doors=1`);
  net = installFetch();
});

function as(address: string | null) {
  mockWallet.isConnected = address !== null;
  mockWallet.walletAddress = address;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const doorCard = () => screen.getByTestId('door-card');

function verifyRoutes() {
  net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
  net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT, OTHER_HEIGHT] }));
}

function knockRoutes(open: Reply | (() => Reply | Promise<Reply>)) {
  net.on('POST', doorPath('challenge'), (c) => ok(challengeData(String(c.body?.visitorAddress))));
  net.on('POST', doorPath('open'), open);
}

/** Holder connected, one door, verified; resolves when the Add form is there. */
async function ownerVerified(log: ReturnType<typeof visitLog> = []) {
  as(FAKE_OWNER);
  net.on('GET', listPath(), ok(listData([doorRecord()])));
  verifyRoutes();
  net.on('GET', /\/log/, logRoute(() => log));
  const view = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
  fireEvent.click(await screen.findByTestId('doors-verify'));
  await screen.findByTestId('doors-add');
  return view;
}

describe('R2-1 add a door reads the server answer { door }', () => {
  it('R2-1a the new door appears with its label and parcel', async () => {
    await ownerVerified();
    const back = doorRecord({ id: 'door_test_0002', parcelTxIndex: 9, label: 'Back door' });
    net.on('POST', listPath(), ok(createData(back), 201));
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '9' } });
    fireEvent.change(screen.getByTestId('doors-add-label'), { target: { value: 'Back door' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    expect((await screen.findByTestId('doors-add-message')).textContent).toBe('Door added on parcel 9.');
    const cards = screen.getAllByTestId('door-card');
    expect(cards).toHaveLength(2);
    expect(cards[1].getAttribute('data-door-id')).toBe('door_test_0002');
    expect(cards[1].textContent).toContain('Back door');
    expect(cards[1].textContent).toContain('Parcel 9');
  });

  it('R2-1b an answer without a door id adds nothing and says so', async () => {
    await ownerVerified();
    net.on('POST', listPath(), ok({ door: { label: 'x' } }, 201));
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '9' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    expect((await screen.findByTestId('doors-add-message')).textContent).toContain('did not include the new door');
    expect(screen.getAllByTestId('door-card')).toHaveLength(1);
  });
});

describe('R2-2 a wallet change resets every door', () => {
  async function openAsHolder() {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    knockRoutes(ok(openData(visitLog(1)[0])));
    const view = render(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(doorCard().getAttribute('data-door-state')).toBe('open'));
    return view;
  }

  it('R2-2a switch to another wallet: locked again, no answer left on screen', async () => {
    const { rerender } = await openAsHolder();
    as(FAKE_STRANGER);
    rerender(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
    expect(doorCard().textContent).not.toContain('Open for you');
    expect(screen.queryByTestId('door-answer')).toBeNull();
  });

  it('R2-2b disconnect: locked again, no answer left on screen', async () => {
    const { rerender } = await openAsHolder();
    as(null);
    rerender(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
    expect(doorCard().textContent).not.toContain('Open for you');
    expect(screen.queryByTestId('door-answer')).toBeNull();
  });

  it('R2-2c an open answer that arrives after the wallet changed is dropped', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    const late = deferred<Reply>();
    knockRoutes(() => late.promise);
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(net.calls.some((c) => c.url === doorPath('open'))).toBe(true));
    as(FAKE_STRANGER);
    rerender(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    await act(async () => {
      late.resolve(ok(openData(visitLog(1)[0])));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
    expect(doorCard().textContent).not.toContain('Open for you');
    expect(screen.queryByTestId('door-answer')).toBeNull();
  });
});

describe('R2-3 the owner session belongs to one wallet on one block', () => {
  it('R2-3a disconnect and reconnect the same wallet: the check is asked for again', async () => {
    const { rerender } = await ownerVerified();
    as(null);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    as(FAKE_OWNER);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.getByTestId('doors-verify')).toBeTruthy();
  });

  it('R2-3b a verify that resolves after a disconnect is discarded', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    const late = deferred<Reply>();
    net.on('POST', '/api/v1/session/verify', () => late.promise);
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await waitFor(() => expect(net.calls.some((c) => c.url === '/api/v1/session/verify')).toBe(true));
    as(null);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await act(async () => {
      late.resolve(ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
      await new Promise((r) => setTimeout(r, 0));
    });
    as(FAKE_OWNER);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.getByTestId('doors-verify')).toBeTruthy();
  });

  it('R2-3c another block height: the check is asked for again', async () => {
    const { rerender } = await ownerVerified();
    net.on('GET', listPath(OTHER_HEIGHT), ok(listData([doorRecord({ blockHeight: OTHER_HEIGHT })])));
    rerender(<DoorsSection height={OTHER_HEIGHT} owner={OWNER} />);
    await settle();
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.getByTestId('doors-verify')).toBeTruthy();
  });

  it('R2-3d an empty signature stops before session/verify', async () => {
    as(FAKE_OWNER);
    mockWallet.signMessage = jest.fn(async () => '');
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    verifyRoutes();
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    expect((await screen.findByTestId('doors-verify-error')).textContent).toContain('no signature');
    expect(net.calls.some((c) => c.url === '/api/v1/session/verify')).toBe(false);
  });
});

describe('R2-4 a refused session on add or log keeps its message visible', () => {
  it('R2-4a the log answers 401: the message shows and the check can be run again', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    verifyRoutes();
    net.on('GET', /\/log/, fail(401, 'Session expired or revoked', 'unverified'));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    const msg = await screen.findByTestId('doors-verify-error');
    expect(msg.textContent).toContain('Session expired or revoked');
    expect(screen.getByTestId('doors-verify')).toBeTruthy();
  });

  it('R2-4b adding answers 403: the message shows', async () => {
    await ownerVerified();
    net.on('POST', listPath(), fail(403, 'Block is not held by this wallet on-chain.', 'ownership_lost'));
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    await waitFor(() => expect(document.body.textContent).toContain('Block is not held by this wallet on-chain.'));
  });
});

describe('R2-5 the log shows the newest visits; a disabled log hides the section', () => {
  it('R2-5a 205 visits: #205 first (round 3: one newest-first request)', async () => {
    await ownerVerified(visitLog(205));
    await waitFor(() => expect(screen.getAllByTestId('door-log-row').length).toBeGreaterThan(0));
    const rows = within(screen.getByTestId('door-log')).getAllByTestId('door-log-row');
    expect(rows[0].querySelector('.font-mono')!.textContent).toBe('#205');
    expect(rows).toHaveLength(50);
    expect(rows[49].querySelector('.font-mono')!.textContent).toBe('#156');
    const logCalls = net.calls.filter((c) => c.url.includes('/log'));
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0].url).toContain('order=desc');
    expect(screen.getByTestId('door-log-chain').textContent).toBe('The newest 50 visits; their chain links check out');
  });

  it('R2-5b the log answers enabled:false: the section goes away', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    verifyRoutes();
    net.on('GET', /\/log/, ok({ enabled: false, logs: [], chainValid: true }));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });
});

describe('R2-6 copy that stays true with allow lists, passes and closed doors', () => {
  it('R2-6a the claim', async () => {
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect((await screen.findByTestId('doors-claim')).textContent).toBe(
      'Opens for the wallet that holds block 720143 on Bitcoin, or a wallet it has allowed, checked live. Every visit is logged.',
    );
  });

  it('R2-6b a door the holder turned off: "Closed by the holder" and no Knock', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord({ enabled: false })])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const card = await screen.findByTestId('door-card');
    expect(card.textContent).toContain('Closed by the holder');
    expect(card.textContent).not.toContain('Locked');
    expect(screen.queryByTestId('door-knock')).toBeNull();
  });

  it('R2-6c a refusal says the signed knock was logged as refused', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    knockRoutes(fail(403, DENY_REASON, 'door_denied'));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');
    expect(answer.textContent).toContain('Your signed knock was logged as refused.');
    expect(answer.textContent).not.toContain('The refusal was signed');
  });
});

describe('R2-7 accessibility', () => {
  it('R2-7a each Knock button names its door', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord(), doorRecord({ id: 'door_test_0002', label: 'Back door' })])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByRole('button', { name: 'Knock on Front gate' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Knock on Back door' })).toBeTruthy();
  });

  it('R2-7b an error answer has no role=alert inside the live region', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    knockRoutes('network');
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');
    expect(answer.closest('[aria-live]')).not.toBeNull();
    expect(answer.closest('[aria-live]')!.querySelector('[role="alert"]')).toBeNull();
  });

  it('R2-7c after the check, focus moves to the Parcel field', async () => {
    await ownerVerified();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('doors-add-parcel')));
  });

  it('R2-7d the Signature disclosure: a named summary with a focus outline, and the full address with a copy button', async () => {
    await ownerVerified(visitLog(1));
    const row = await within(await screen.findByTestId('door-log')).findByTestId('door-log-row');
    const summary = row.querySelector('summary')!;
    expect(summary.textContent).toContain('Signature');
    expect(summary.textContent).toContain('visit #1 on Front gate');
    expect(summary.className).toMatch(/focus-visible:outline/);
    expect(summary.className).not.toMatch(/(^|\s)(inline-)?flex(\s|$)/);
    expect(within(row).getByTestId('door-log-address').textContent).toBe(FAKE_OWNER);
    expect(within(row).getByRole('button', { name: 'Copy address' })).toBeTruthy();
  });
});

describe('R2-8 only a real allow opens; plain words while waiting', () => {
  beforeEach(() => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
  });

  it('R2-8a a 200 whose receipt says deny does not open the door', async () => {
    const entry = visitLog(2)[1];
    expect(entry.decision).toBe('deny');
    // A malformed server answer: 200 and open:true, but the receipt records a deny.
    const allowed = openData(visitLog(1)[0]);
    knockRoutes(ok({ ...allowed, receipt: { ...allowed.receipt, decision: entry.decision, authMethod: entry.authMethod } }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await screen.findByTestId('door-answer');
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
    expect(doorCard().textContent).not.toContain('Open for you');
  });

  it('R2-8b a 429 says to wait, with the seconds from Retry-After', async () => {
    knockRoutes(fail(429, 'Rate limit exceeded', 'rate_limited', { 'Retry-After': '15' }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    expect((await screen.findByTestId('door-answer')).textContent).toBe('Too many tries in a short time. Wait 15 seconds and try again.');
  });

  it('R2-8c "Sign in your wallet…" while signing, then "Checking with Bitcoin…" while the server checks', async () => {
    const sig = deferred<string>();
    mockWallet.signMessage = jest.fn(() => sig.promise);
    const open = deferred<Reply>();
    knockRoutes(() => open.promise);
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-knock').textContent).toBe('Sign in your wallet…'));
    await act(async () => {
      sig.resolve('SIGNED');
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByTestId('door-knock').textContent).toBe('Checking with Bitcoin…'));
    await act(async () => {
      open.resolve(fail(403, DENY_REASON, 'door_denied'));
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByTestId('door-knock').textContent).toBe('Knock'));
  });
});
