/**
 * @jest-environment jsdom
 */

/**
 * The Doors section of the block page (UI on PR 337's door routes). The wallet
 * hook and `fetch` are mocked; every door state on screen must come from a
 * server answer. Fixture addresses are the made-up ones of __tests__/doors/.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const FAKE_OWNER = 'bc1qfakeowner000000000000000000000000000001';
const FAKE_STRANGER = 'bc1qfakestranger000000000000000000000000005';
const HEIGHT = 720143;
const DOOR_ID = 'door_test_0001';
const TOKEN = 'bg_vfy_fake_owner';

const mockWallet: {
  isConnected: boolean;
  walletAddress: string | null;
  signMessage: jest.Mock;
} = { isConnected: false, walletAddress: null, signMessage: jest.fn() };
jest.mock('@/context/GlobalWalletContext', () => ({ useGlobalWallet: () => mockWallet }));
const mockOpenWalletModal = jest.fn();
jest.mock('@/lib/open-wallet-modal', () => ({ openWalletModal: (...a: unknown[]) => mockOpenWalletModal(...a) }));

import DoorsSection, { DOOR_CLAIM, REFUSED_LINE } from '@/app/(site)/block/[height]/doors-section';
import { doorsUiFlagOn } from '@/lib/doors/client';

const OWNER = { onChainOwner: FAKE_OWNER, registeredOwner: FAKE_OWNER };

const door = (over: Record<string, unknown> = {}) => ({
  id: DOOR_ID,
  blockHeight: HEIGHT,
  parcelTxIndex: 3,
  label: 'Front gate',
  geometry: { posX: 0, posY: 0, posZ: 0, rotY: 0, widthM: 1.2, heightM: 2.2 },
  enabled: true,
  locked: true,
  ...over,
});

const KNOCK_MESSAGE = `Block Genomics Door Knock v1\nblock: ${HEIGHT}\nparcel: 3\ndoor: ${DOOR_ID}\nnonce: n-test`;

const receipt = (visitor: string, decision: 'allow' | 'deny') => ({
  id: 'log_1',
  doorId: DOOR_ID,
  blockHeight: HEIGHT,
  parcelTxIndex: 3,
  seq: 1,
  visitorAddress: visitor,
  decision,
  authMethod: decision === 'allow' ? 'owner' : 'denied',
  passId: null,
  prevHash: 'sha256:' + '0'.repeat(64),
  entryHash: 'sha256:' + 'a'.repeat(64),
  serverSig: null,
  serverKid: null,
  occurredAt: '2026-12-17T09:30:00.000Z',
});

const logEntry = (visitor: string, decision: 'allow' | 'deny', seq: number) => ({
  ...receipt(visitor, decision),
  id: `log_${seq}`,
  seq,
  passOwnerAddress: null,
  passSignature: null,
  knockMessage: KNOCK_MESSAGE,
  visitorSignature: `SIG_TEST_${seq}`,
});

type Reply = { status: number; body: unknown } | 'network';
type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };
let routes: Array<{ match: (url: string, method: string) => boolean; reply: Reply | (() => Reply) }> = [];
let calls: Call[] = [];

function on(method: string, path: string | RegExp, reply: Reply | (() => Reply)) {
  routes.unshift({
    match: (url, m) => m === method && (typeof path === 'string' ? url.split('?')[0] === path : path.test(url)),
    reply,
  });
}

const ok = (data: unknown) => ({ status: 200, body: { success: true, data } });
const listPath = `/api/v1/blocks/${HEIGHT}/doors`;
const doorPath = (tail: string) => `${listPath}/${DOOR_ID}/${tail}`;

beforeEach(() => {
  routes = [];
  calls = [];
  mockWallet.isConnected = false;
  mockWallet.walletAddress = null;
  mockWallet.signMessage = jest.fn(async (m: string) => `SIGNED(${m.length})`);
  mockOpenWalletModal.mockReset();
  delete process.env.NEXT_PUBLIC_DOORS_UI;
  window.history.replaceState({}, '', `/block/${HEIGHT}?doors=1`);
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({
      url,
      method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    const route = routes.find((r) => r.match(url, method));
    if (!route) throw new Error(`unexpected fetch ${method} ${url}`);
    const reply = typeof route.reply === 'function' ? route.reply() : route.reply;
    if (reply === 'network') throw new TypeError('Failed to fetch');
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body } as Response;
  }) as unknown as typeof fetch;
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
    on('GET', listPath, ok({ enabled: true, doors: [door()] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByTestId('block-doors')).toBeTruthy();
  });

  it('server reports doors disabled: no section, and only the list was asked', async () => {
    as(FAKE_OWNER);
    on('GET', listPath, ok({ enabled: false, doors: [] }));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(container.innerHTML).toBe('');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${listPath}`]);
  });
});

describe('list', () => {
  it('a visitor sees each door: label, parcel, Locked, the claim, and a connect button', async () => {
    on('GET', listPath, ok({ enabled: true, doors: [door()] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const card = await screen.findByTestId('door-card');
    expect(card.textContent).toContain('Front gate');
    expect(card.textContent).toContain('Parcel 3');
    expect(card.textContent).toContain('Locked');
    expect(card.getAttribute('data-door-state')).toBe('locked');
    expect(screen.getByTestId('doors-claim').textContent).toBe(DOOR_CLAIM(HEIGHT));
    expect(DOOR_CLAIM(HEIGHT)).toBe(
      'Opens only for the wallet that holds block 720143 on Bitcoin, checked live. Every visit is signed and logged.',
    );
    expect(document.body.textContent).not.toMatch(/unhackable/i);
    fireEvent.click(screen.getByTestId('door-connect'));
    expect(mockOpenWalletModal).toHaveBeenCalled();
    expect(screen.queryByTestId('doors-owner')).toBeNull();
  });

  it('no doors and not the holder: nothing', async () => {
    as(FAKE_STRANGER);
    on('GET', listPath, ok({ enabled: true, doors: [] }));
    const { container } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await settle();
    expect(container.innerHTML).toBe('');
  });
});

describe('owner', () => {
  it('without a verified session: the verify button, no form, no log', async () => {
    as(FAKE_OWNER);
    on('GET', listPath, ok({ enabled: true, doors: [] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByTestId('doors-verify')).toBeTruthy();
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.queryByTestId('door-log')).toBeNull();
  });

  it('verify, then Add a door and the log (both with the session token)', async () => {
    as(FAKE_OWNER);
    on('GET', listPath, ok({ enabled: true, doors: [door()] }));
    on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    on('GET', doorPath('log'), ok({ enabled: true, logs: [logEntry(FAKE_OWNER, 'allow', 1), logEntry(FAKE_STRANGER, 'deny', 2)], chainValid: true }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');

    const verify = calls.find((c) => c.url === '/api/v1/session/verify')!;
    expect(verify.body).toMatchObject({ walletAddress: FAKE_OWNER, message: 'session message', blocks: [HEIGHT] });
    expect(mockWallet.signMessage).toHaveBeenCalledWith('session message');

    const rows = await screen.findAllByTestId('door-log-row');
    expect(rows.map((r) => r.getAttribute('data-decision'))).toEqual(['refused', 'opened']); // newest first
    expect(rows[1].textContent).toContain('2026-12-17 09:30 UTC');
    expect(rows[1].textContent).toContain('bc1qfake…0001');
    expect(rows[1].textContent).not.toContain(FAKE_OWNER);
    expect(within(rows[1]).getByTestId('door-log-message').textContent).toBe(KNOCK_MESSAGE);
    expect(within(rows[1]).getByTestId('door-log-signature').textContent).toBe('SIG_TEST_1');
    expect(rows[1].textContent).toContain('BIP-322');
    expect(screen.getByTestId('door-log').textContent).toContain('Chain checks out');
    const logCall = calls.find((c) => c.url.startsWith(doorPath('log')))!;
    expect(logCall.headers.Authorization).toBe(`Bearer ${TOKEN}`);

    on('POST', listPath, { status: 201, body: { success: true, data: { ...door({ id: 'door_test_0002', parcelTxIndex: 9, label: 'Back door' }), allowList: [] } } });
    on('GET', /\/doors\/door_test_0002\/log/, ok({ enabled: true, logs: [], chainValid: true }));
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '9' } });
    fireEvent.change(screen.getByTestId('doors-add-label'), { target: { value: 'Back door' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    await waitFor(() => expect(screen.getAllByTestId('door-card')).toHaveLength(2));
    const create = calls.find((c) => c.method === 'POST' && c.url === listPath)!;
    expect(create.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(create.body).toEqual({ parcelTxIndex: 9, label: 'Back door' });
    expect(screen.getByTestId('doors-add-message').textContent).toBe('Door added on parcel 9.');
  });

  it('a session the chain does not confirm for this block stays unverified', async () => {
    as(FAKE_OWNER);
    on('GET', listPath, ok({ enabled: true, doors: [] }));
    on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    expect((await screen.findByTestId('doors-verify-error')).textContent).toContain('did not confirm');
    expect(screen.queryByTestId('doors-add')).toBeNull();
  });

  it('a bad parcel number is caught before any request', async () => {
    as(FAKE_OWNER);
    on('GET', listPath, ok({ enabled: true, doors: [] }));
    on('POST', '/api/v1/session/start', ok({ message: 'm' }));
    on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');
    const before = calls.length;
    fireEvent.change(screen.getByTestId('doors-add-parcel'), { target: { value: '-2' } });
    fireEvent.click(screen.getByTestId('doors-add-submit'));
    expect((await screen.findByTestId('doors-add-message')).textContent).toContain('whole number');
    expect(calls.length).toBe(before);
  });
});

describe('knock', () => {
  beforeEach(() => {
    on('GET', listPath, ok({ enabled: true, doors: [door()] }));
    on('POST', doorPath('challenge'), ok({ nonce: 'n-test', knockMessage: KNOCK_MESSAGE, purpose: 'door.enter', doorId: DOOR_ID }));
  });

  it('opened: the challenge names the connected wallet, the signed text goes to open, the door opens on the answer', async () => {
    as(FAKE_OWNER);
    on('POST', doorPath('open'), ok({ open: true, authMethod: 'owner', insidePayload: null, receipt: receipt(FAKE_OWNER, 'allow') }));
    render(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');

    const challenge = calls.find((c) => c.url === doorPath('challenge'))!;
    expect(challenge.body).toEqual({ visitorAddress: FAKE_OWNER });
    expect(mockWallet.signMessage).toHaveBeenCalledWith(KNOCK_MESSAGE);
    const open = calls.find((c) => c.url === doorPath('open'))!;
    expect(open.body).toEqual({ visitorAddress: FAKE_OWNER, knockMessage: KNOCK_MESSAGE, visitorSignature: `SIGNED(${KNOCK_MESSAGE.length})` });

    expect(answer.getAttribute('data-answer')).toBe('opened');
    expect(answer.textContent).toContain('Opened: you hold this block');
    expect(doorCard().getAttribute('data-door-state')).toBe('open');
    expect(doorCard().textContent).toContain('Open for you');
    const row = within(answer).getByTestId('door-log-row');
    expect(row.getAttribute('data-decision')).toBe('opened');
    expect(within(row).getByTestId('door-log-message').textContent).toBe(KNOCK_MESSAGE);
  });

  it('refused: the fixed line, the server reason, and the door stays locked', async () => {
    as(FAKE_STRANGER);
    on('POST', doorPath('open'), { status: 403, body: { success: false, error: 'Wallet is not the live block owner', code: 'door_denied' } });
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    const answer = await screen.findByTestId('door-answer');
    expect(answer.getAttribute('data-answer')).toBe('refused');
    expect(answer.textContent).toContain(REFUSED_LINE);
    expect(answer.textContent).toContain('Wallet is not the live block owner');
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('a network error shows the error and leaves the door as it was (locked, then open)', async () => {
    as(FAKE_OWNER);
    let openReply: Reply = 'network';
    on('POST', doorPath('open'), () => openReply);
    render(<DoorsSection height={HEIGHT} owner={{ onChainOwner: null, registeredOwner: null }} />);

    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').getAttribute('data-answer')).toBe('error'));
    expect(screen.getByTestId('door-answer').textContent).toContain('could not be reached');
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');

    openReply = ok({ open: true, authMethod: 'owner', insidePayload: null, receipt: receipt(FAKE_OWNER, 'allow') });
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(doorCard().getAttribute('data-door-state')).toBe('open'));

    openReply = 'network';
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(screen.getByTestId('door-answer').getAttribute('data-answer')).toBe('error'));
    expect(doorCard().getAttribute('data-door-state')).toBe('open');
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
    expect(calls.some((c) => c.url === doorPath('open'))).toBe(false);
    expect(doorCard().getAttribute('data-door-state')).toBe('locked');
  });

  it('the server turning doors off mid-visit hides the section', async () => {
    as(FAKE_STRANGER);
    on('POST', doorPath('challenge'), { status: 503, body: { success: false, error: 'Doors are not enabled', code: 'doors_disabled' } });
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
