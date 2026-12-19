/**
 * @jest-environment jsdom
 */

/**
 * The Doors section of the block page: base flows. The wallet hook and `fetch`
 * are mocked; every answer is built from the server's own code
 * (doors-ui-fixtures.ts). Round 2's per-item checks are in block-doors-r2.test.tsx;
 * the client against the real routes is __tests__/doors/client-contract.test.ts.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockWallet: { isConnected: boolean; walletAddress: string | null; signMessage: jest.Mock } = {
  isConnected: false,
  walletAddress: null,
  signMessage: jest.fn(),
};
jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => mockWallet }));
const mockOpenWalletModal = jest.fn();
jest.mock('@/lib/open-wallet-modal', () => ({ openWalletModal: (...a: unknown[]) => mockOpenWalletModal(...a) }));
jest.mock('@/lib/block-event-core', () => {
  // The door hash helpers load the event signer, which needs TextEncoder; jsdom has none.
  const { TextEncoder, TextDecoder } = jest.requireActual('util');
  Object.assign(globalThis, { TextEncoder, TextDecoder });
  return jest.requireActual('@/lib/block-event-core');
});

import DoorsSection from '@/app/(site)/block/[height]/doors-section';
import { doorsUiFlagOn } from '@/lib/doors/client';
import {
  FAKE_OWNER,
  FAKE_STRANGER,
  HEIGHT,
  TOKEN,
  challengeData,
  createData,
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
const NOBODY = { onChainOwner: null, registeredOwner: null };

let net: ReturnType<typeof installFetch>;

beforeEach(() => {
  mockWallet.isConnected = false;
  mockWallet.walletAddress = null;
  mockWallet.signMessage = jest.fn(async (m: string) => `SIGNED(${m.length})`);
  mockOpenWalletModal.mockReset();
  delete process.env.NEXT_PUBLIC_DOORS_UI;
  window.history.replaceState({}, '', `/block/${HEIGHT}?doors=1`);
  net = installFetch();
});

afterAll(() => {
  delete process.env.NEXT_PUBLIC_DOORS_UI;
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
  net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
}

describe('flag', () => {
  it('reads the env flag or ?doors=1; off by default', () => {
    expect(doorsUiFlagOn('', undefined)).toBe(false);
    expect(doorsUiFlagOn('?doors=0', undefined)).toBe(false);
    expect(doorsUiFlagOn('?doors=1', undefined)).toBe(true);
    expect(doorsUiFlagOn('', '1')).toBe(true);
  });

  it('flag off: no section and no fetch at all, holder or not', async () => {
    window.history.replaceState({}, '', `/block/${HEIGHT}`);
    as(FAKE_OWNER);
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(container.innerHTML).toBe('');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('NEXT_PUBLIC_DOORS_UI=1 turns it on without the query', async () => {
    window.history.replaceState({}, '', `/block/${HEIGHT}`);
    process.env.NEXT_PUBLIC_DOORS_UI = '1';
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByTestId('block-doors')).toBeTruthy();
  });

  it('server reports doors disabled (the route answers enabled:false): no section, only the list was asked', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok({ enabled: false, doors: [] }));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(container.innerHTML).toBe('');
    expect(net.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${listPath()}`]);
  });
});

describe('list', () => {
  it('a visitor sees each door: label, parcel, Locked, and a connect button', async () => {
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const card = await screen.findByTestId('door-card');
    expect(card.textContent).toContain('Front gate');
    expect(card.textContent).toContain('Parcel 3');
    expect(card.textContent).toContain('Locked');
    expect(card.getAttribute('data-door-state')).toBe('locked');
    expect(document.body.textContent).not.toMatch(/unhackable/i);
    fireEvent.click(screen.getByTestId('door-connect'));
    expect(mockOpenWalletModal).toHaveBeenCalled();
    expect(screen.queryByTestId('doors-owner')).toBeNull();
  });

  it('no doors and not the holder: nothing', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([])));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(container.innerHTML).toBe('');
  });
});

describe('owner', () => {
  it('without a verified session: the verify button, no form, no log', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByTestId('doors-verify')).toBeTruthy();
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.queryByTestId('door-log')).toBeNull();
  });

  it('verify, then the log (newest first, chained) and Add a door, both with the session token', async () => {
    as(FAKE_OWNER);
    const log = visitLog(2);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    verifyRoutes();
    net.on('GET', /\/doors\/door_test_0001\/log/, logRoute(() => log));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');

    const verify = net.calls.find((c) => c.url === '/api/v1/session/verify')!;
    expect(verify.body).toMatchObject({ walletAddress: FAKE_OWNER, message: 'session message', blocks: [HEIGHT] });
    expect(mockWallet.signMessage).toHaveBeenCalledWith('session message');

    const rows = await screen.findAllByTestId('door-log-row');
    expect(rows.map((r) => r.getAttribute('data-decision'))).toEqual(['refused', 'opened']);
    expect(rows[1].textContent).toContain('2026-12-17 09:31 UTC');
    expect(within(rows[1]).getByTestId('door-log-message').textContent).toBe(log[0].knockMessage);
    expect(within(rows[1]).getByTestId('door-log-message').textContent).toContain(`Visitor: ${FAKE_OWNER}`);
    expect(within(rows[1]).getByTestId('door-log-signature').textContent).toBe('SIG_TEST_1');
    expect(screen.getByTestId('door-log-chain').textContent).toBe('All 2 visits; their chain links check out');
    expect(net.calls.find((c) => c.url.startsWith(doorPath('log')))!.headers.Authorization).toBe(`Bearer ${TOKEN}`);

    const back = doorRecord({ id: 'door_test_0002', parcelTxIndex: 9, label: 'Back door' });
    net.on('POST', listPath(), ok(createData(back), 201));
    net.on('GET', /\/doors\/door_test_0002\/log/, logRoute(() => []));
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '9' } });
    fireEvent.change(screen.getByTestId('doors-add-label'), { target: { value: 'Back door' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    await waitFor(() => expect(screen.getAllByTestId('door-card')).toHaveLength(2));
    const create = net.calls.find((c) => c.method === 'POST' && c.url === listPath())!;
    expect(create.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(create.body).toEqual({ parcelTxIndex: 9, label: 'Back door' });
  });

  it('a chain the server reports broken says so for the visits shown', async () => {
    as(FAKE_OWNER);
    const log = visitLog(3);
    log[1] = { ...log[1], visitorSignature: 'EDITED' };
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    verifyRoutes();
    net.on('GET', /\/log/, logRoute(() => log));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await waitFor(() =>
      expect(screen.getByTestId('door-log-chain').textContent).toBe('All 3 visits; their chain links do not check out'),
    );
  });

  it('a session the chain does not confirm for this block stays unverified', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    expect((await screen.findByTestId('doors-verify-error')).textContent).toContain('did not confirm');
    expect(screen.queryByTestId('doors-add')).toBeNull();
  });

  it('a bad parcel number is caught before any request', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([])));
    verifyRoutes();
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');
    const before = net.calls.length;
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '-2' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    expect((await screen.findByTestId('doors-add-message')).textContent).toContain('whole number');
    expect(net.calls.length).toBe(before);
  });
});

describe('knock', () => {
  beforeEach(() => {
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', doorPath('challenge'), (c) => ok(challengeData(String(c.body?.visitorAddress))));
  });

  it('opened: the challenge names the connected wallet, the signed text goes to open, the door opens on the answer', async () => {
    as(FAKE_OWNER);
    const [entry] = visitLog(1);
    net.on('POST', doorPath('open'), ok(openData(entry)));
    render(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');

    const knockText = challengeData(FAKE_OWNER).knockMessage;
    expect(net.calls.find((c) => c.url === doorPath('challenge'))!.body).toEqual({ visitorAddress: FAKE_OWNER });
    expect(mockWallet.signMessage).toHaveBeenCalledWith(knockText);
    expect(net.calls.find((c) => c.url === doorPath('open'))!.body).toEqual({
      visitorAddress: FAKE_OWNER,
      knockMessage: knockText,
      visitorSignature: `SIGNED(${knockText.length})`,
    });

    expect(answer.getAttribute('data-answer')).toBe('opened');
    expect(answer.textContent).toContain('Opened: you hold this block');
    expect(doorCard().getAttribute('data-door-state')).toBe('open');
    expect(doorCard().textContent).toContain('Open for you');
    const row = within(answer).getByTestId('door-log-row');
    expect(row.getAttribute('data-decision')).toBe('opened');
    expect(within(row).getByTestId('door-log-message').textContent).toBe(knockText);
    // Round 6: the signature shown is the one the server logged (its canonical base64), not the wallet's spelling.
    expect(within(row).getByTestId('door-log-signature').textContent).toBe(entry.visitorSignature);
  });

  it('refused (403 door_denied): the refusal, the server reason, and the door stays locked', async () => {
    as(FAKE_STRANGER);
    net.on('POST', doorPath('open'), fail(403, DENY_REASON, 'door_denied'));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');
    expect(answer.getAttribute('data-answer')).toBe('refused');
    expect(answer.textContent).toContain('Refused: this door opens only for the holder');
    expect(answer.textContent).toContain(DENY_REASON);
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('server errors show their text and leave the door as it was: 401 bad signature, 503 chain unavailable', async () => {
    as(FAKE_STRANGER);
    let reply: Reply = fail(401, 'Invalid visitor BIP-322 signature', 'invalid_signature');
    net.on('POST', doorPath('open'), () => reply);
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').textContent).toBe('Invalid visitor BIP-322 signature'));
    reply = fail(503, 'On-chain ownership could not be confirmed right now. Retry shortly.', 'onchain_unavailable', { 'Retry-After': '15' });
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').textContent).toContain('could not be confirmed right now'));
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('a network error shows the error and leaves the door as it was (locked, then open)', async () => {
    as(FAKE_OWNER);
    let openReply: Reply = 'network';
    const [entry] = visitLog(1);
    net.on('POST', doorPath('open'), () => openReply);
    render(<DoorsSection height={HEIGHT} owner={NOBODY} />);

    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').getAttribute('data-answer')).toBe('error'));
    expect(screen.getByTestId('door-answer').textContent).toContain('could not be reached');
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');

    openReply = ok(openData(entry));
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(doorCard().getAttribute('data-door-state')).toBe('open'));

    // Open for this wallet: no Knock to press (round 3, doorqc N3); Close goes back to the locked view.
    expect(screen.queryByTestId('door-knock')).toBeNull();
    fireEvent.click(screen.getByTestId('door-close'));
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
    openReply = 'network';
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').getAttribute('data-answer')).toBe('error'));
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('a declined signature: no open request, the door unchanged', async () => {
    as(FAKE_STRANGER);
    mockWallet.signMessage = jest.fn(async () => {
      throw new Error('User rejected the request');
    });
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');
    expect(answer.textContent).toContain('did not sign');
    expect(net.calls.some((c) => c.url === doorPath('open'))).toBe(false);
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('the server turning doors off mid-visit (503 doors_disabled) hides the section', async () => {
    as(FAKE_STRANGER);
    net.on('POST', doorPath('challenge'), fail(503, 'Doors are not enabled', 'doors_disabled'));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('the door visual turns off its animation under reduced motion', async () => {
    as(FAKE_STRANGER);
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const visual = await screen.findByTestId('door-visual');
    expect(visual.innerHTML).toContain('motion-reduce:transition-none');
  });
});
