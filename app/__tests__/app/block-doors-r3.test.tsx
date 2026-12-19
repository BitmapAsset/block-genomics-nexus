/**
 * @jest-environment jsdom
 */

/**
 * Round 3 of the Doors UI review (NEON-REVIEW2 N1, N2, N4), one describe per
 * item. Each test fails on f4e0b06b's client.ts + doors-section.tsx and passes
 * after (checked in a scratch copy, see doorui1214/DONE.md). Answers are built
 * from the server's own code (doors-ui-fixtures.ts); copy is written out here.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
  DENY_REASON,
  FAKE_OWNER,
  FAKE_STRANGER,
  HEIGHT,
  TOKEN,
  challengeData,
  deferred,
  doorPath,
  doorRecord,
  fail,
  installFetch,
  listData,
  listPath,
  logRoute,
  logRouteAnswer,
  ok,
  openData,
  visitLog,
  signRows,
  type Reply,
} from './doors-ui-fixtures';

const OWNER = { onChainOwner: FAKE_OWNER, registeredOwner: FAKE_OWNER };
const NOBODY = { onChainOwner: null, registeredOwner: null };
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

const calledTo = (path: string) => net.calls.filter((c) => c.url.split('?')[0] === path);

describe('R3-N1 the owner log: one newest-first request, cancelled when stale, exact chain wording', () => {
  async function ownerWithLog(reply: (c: Parameters<ReturnType<typeof logRoute>>[0]) => Reply | Promise<Reply>) {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    net.on('GET', /\/log/, reply);
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');
  }

  it('R3-N1a 260 visits: one request (order=desc, limit=50), "The newest 50 visits; their chain links check out"', async () => {
    const all = visitLog(260);
    await ownerWithLog(logRoute(() => all));
    await waitFor(() => expect(screen.getByTestId('door-log-chain').textContent).toBe('The newest 50 visits; their chain links check out'));
    const logCalls = calledTo(doorPath('log'));
    expect(logCalls).toHaveLength(1);
    expect(new URL(logCalls[0].url, 'http://x').searchParams.get('order')).toBe('desc');
    expect(new URL(logCalls[0].url, 'http://x').searchParams.get('limit')).toBe('50');
    expect(document.body.textContent).not.toContain('Chain checks out');
  });

  it('R3-N1b the server says the page checks out but the rows skip a visit: "do not check out"', async () => {
    const all = visitLog(8);
    await ownerWithLog((c) => {
      const answer = logRouteAnswer(all, c.url, `Bearer ${TOKEN}`);
      if (answer === 'network') return answer;
      const body = answer.body as { data: { logs: { seq: number }[]; chainValid: boolean } };
      // A page with #5 missing, still flagged valid: only the client's continuity check can catch it.
      body.data.logs = body.data.logs.filter((e) => e.seq !== 5);
      body.data.chainValid = true;
      return answer;
    });
    await waitFor(() => expect(screen.getByTestId('door-log-chain').getAttribute('data-chain')).toBe('broken'));
    // Round 4 (F1): rows #8..#1 with #5 missing are not the whole log.
    expect(screen.getByTestId('door-log-chain').textContent).toBe('The newest 7 visits; their chain links do not check out');
  });

  it('R3-N1c a knock cancels the log read still in flight', async () => {
    const first = deferred<Reply>();
    let n = 0;
    const all = visitLog(1);
    await ownerWithLog((c) => (++n === 1 ? first.promise : logRouteAnswer(all, c.url, `Bearer ${TOKEN}`)));
    net.on('POST', doorPath('challenge'), (c) => ok(challengeData(String(c.body?.visitorAddress))));
    net.on('POST', doorPath('open'), fail(403, DENY_REASON, 'door_denied'));
    await waitFor(() => expect(calledTo(doorPath('log'))).toHaveLength(1));
    fireEvent.click(screen.getByTestId('door-knock'));
    await waitFor(() => expect(calledTo(doorPath('log'))).toHaveLength(2));
    expect(calledTo(doorPath('log'))[0].signal?.aborted).toBe(true);
    await act(async () => {
      first.resolve(logRouteAnswer(visitLog(30), '/x?order=desc&limit=50', `Bearer ${TOKEN}`));
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByTestId('door-log-chain').textContent).toBe('The only visit; its chain link checks out'));
  });
});

describe('R3-N2 a wallet or block change mid-flight never prompts the wallet or posts', () => {
  beforeEach(() => {
    net.on('GET', listPath(), ok(listData([doorRecord()])));
  });

  it('R3-N2a switch while the challenge is pending: no wallet prompt and no /open', async () => {
    as(FAKE_OWNER);
    const challenge = deferred<Reply>();
    net.on('POST', doorPath('challenge'), () => challenge.promise);
    net.on('POST', doorPath('open'), ok({}));
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(calledTo(doorPath('challenge'))).toHaveLength(1));
    as(FAKE_STRANGER);
    rerender(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    await act(async () => {
      challenge.resolve(ok(challengeData(FAKE_OWNER)));
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle();
    expect(mockWallet.signMessage).not.toHaveBeenCalled();
    expect(calledTo(doorPath('open'))).toHaveLength(0);
  });

  it('R3-N2b disconnect while the wallet prompt is open: the signature is not posted', async () => {
    as(FAKE_OWNER);
    const sig = deferred<string>();
    mockWallet.signMessage = jest.fn(() => sig.promise);
    net.on('POST', doorPath('challenge'), (c) => ok(challengeData(String(c.body?.visitorAddress))));
    net.on('POST', doorPath('open'), ok({}));
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    await waitFor(() => expect(mockWallet.signMessage).toHaveBeenCalled());
    as(null);
    rerender(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    await act(async () => {
      sig.resolve('SIGNED');
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle();
    expect(calledTo(doorPath('open'))).toHaveLength(0);
  });

  it('R3-N2c verify: disconnect and reconnect the same wallet while it runs; no verify POST, no session', async () => {
    as(FAKE_OWNER);
    const sig = deferred<string>();
    mockWallet.signMessage = jest.fn(() => sig.promise);
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    net.on('GET', /\/log/, logRoute(() => []));
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await waitFor(() => expect(mockWallet.signMessage).toHaveBeenCalled());
    as(null);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    as(FAKE_OWNER);
    rerender(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await act(async () => {
      sig.resolve('SIGNED');
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle();
    expect(calledTo('/api/v1/session/verify')).toHaveLength(0);
    expect(screen.queryByTestId('doors-add')).toBeNull();
    expect(screen.getByTestId('doors-verify').textContent).toBe('Check that I hold this block · 1 signature');
  });

  it('R3-N2d another block: its doors replace the old ones at once, nothing of the old block stays on screen', async () => {
    as(FAKE_STRANGER);
    const next = deferred<Reply>();
    net.on('GET', listPath(OTHER_HEIGHT), () => next.promise);
    const { rerender } = render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    await screen.findByTestId('door-card');
    rerender(<DoorsSection height={OTHER_HEIGHT} owner={OWNER} />);
    expect(screen.queryByTestId('door-card')).toBeNull();
    await act(async () => {
      next.resolve(ok(listData([doorRecord({ id: 'door_test_0009', blockHeight: OTHER_HEIGHT, label: 'Side gate' })])));
      await new Promise((r) => setTimeout(r, 0));
    });
    const card = await screen.findByTestId('door-card');
    expect(card.getAttribute('data-door-id')).toBe('door_test_0009');
  });
});

describe('R3-N4 the check button says what is happening', () => {
  it('R3-N4a "Starting the check…", then "Sign in your wallet…", then "Checking with Bitcoin…"', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    const start = deferred<Reply>();
    const sig = deferred<string>();
    const verify = deferred<Reply>();
    mockWallet.signMessage = jest.fn(() => sig.promise);
    net.on('POST', '/api/v1/session/start', () => start.promise);
    net.on('POST', '/api/v1/session/verify', () => verify.promise);
    net.on('GET', /\/log/, logRoute(() => []));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const button = await screen.findByTestId('doors-verify');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('doors-verify').textContent).toBe('Starting the check…'));
    await act(async () => {
      start.resolve(ok({ message: 'session message' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByTestId('doors-verify').textContent).toBe('Sign in your wallet…'));
    await act(async () => {
      sig.resolve('SIGNED');
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByTestId('doors-verify').textContent).toBe('Checking with Bitcoin…'));
    await act(async () => {
      verify.resolve(ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByTestId('doors-add');
  });
});

describe('R3-QC browser check of round 2 (doorqc N3, N4)', () => {
  it('R3-QC1 open for this wallet: no "Knock" button; "Close" resets the view only, with a note saying so', async () => {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', doorPath('challenge'), (c) => ok(challengeData(String(c.body?.visitorAddress))));
    net.on('POST', doorPath('open'), ok(openData(visitLog(1)[0])));
    render(<DoorsSection height={HEIGHT} owner={NOBODY} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Knock on Front gate' }));
    await waitFor(() => expect(screen.getByTestId('door-card').getAttribute('data-door-state')).toBe('open'));
    expect(screen.queryByRole('button', { name: /Knock/ })).toBeNull();
    expect(screen.getByTestId('door-close-note').textContent).toContain('Closing only changes this page');
    const calls = net.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Close Front gate' }));
    expect(net.calls.length).toBe(calls);
    expect(screen.getByTestId('door-card').getAttribute('data-door-state')).toBe('locked');
    expect(screen.queryByTestId('door-answer')).toBeNull();
    expect(screen.getByRole('button', { name: 'Knock on Front gate' })).toBeTruthy();
  });

  it('R3-QC2 door cards fill the row: a wrapping list whose items grow, no half-width grid columns', async () => {
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const list = await screen.findByTestId('doors-list');
    expect(list.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex', 'flex-wrap']));
    expect(list.className).not.toMatch(/grid-cols-2/);
    const item = list.querySelector('li')!;
    expect(item.className.split(/\s+/)).toEqual(expect.arrayContaining(['min-w-0', 'flex-[1_1_420px]']));
  });
});

describe('R4-F1 the client chain check and its wording at the edges (NEON-REVIEW3 F1)', () => {
  /** Owner verified; the log route answers the fixture page for `all`, then `edit` changes it (server still says valid). */
  async function ownerSees(all: ReturnType<typeof visitLog>, edit: (logs: Record<string, unknown>[]) => Record<string, unknown>[]) {
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    net.on('GET', /\/log/, (c) => {
      const answer = logRouteAnswer(all, c.url, `Bearer ${TOKEN}`);
      if (answer === 'network') return answer;
      const body = answer.body as { data: { logs: Record<string, unknown>[]; chainValid: boolean } };
      body.data.logs = edit(body.data.logs);
      body.data.chainValid = true;
      return answer;
    });
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    await screen.findByTestId('doors-add');
    return waitFor(() => screen.getByTestId('door-log-chain'));
  }

  it('R4-F1a rows without hashes: "do not check out", and the rows still render', async () => {
    const line = await ownerSees(visitLog(2), (logs) => logs.map((e) => ({ ...e, prevHash: undefined, entryHash: undefined })));
    expect(line.textContent).toBe('All 2 visits; their chain links do not check out');
    expect(screen.getAllByTestId('door-log-row')).toHaveLength(2);
  });

  it('R4-F1b visit #1 whose prevHash is not the genesis value: "does not check out"', async () => {
    const line = await ownerSees(visitLog(1), (logs) => logs.map((e) => ({ ...e, prevHash: 'sha256:' + '1'.repeat(64) })));
    expect(line.textContent).toBe('The only visit; its chain link does not check out');
  });

  it('R4-F1c rows #8..#1 with #5 missing are not "All"', async () => {
    const line = await ownerSees(visitLog(8), (logs) => logs.filter((e) => e.seq !== 5));
    expect(line.textContent).toBe('The newest 7 visits; their chain links do not check out');
  });

  it('R4-F1d a lone row #2: "The newest visit" (singular)', async () => {
    const line = await ownerSees(visitLog(2), (logs) => logs.filter((e) => e.seq === 2));
    expect(line.textContent).toBe('The newest visit; its chain link checks out');
  });
});

describe('R8 the UI while visits cannot be server-signed, and the server signature on log rows', () => {
  it('R8-a the list says knocking is unavailable: the plain note, no Knock and no connect button', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()], false)));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    const card = await screen.findByTestId('door-card');
    expect(screen.getByTestId('door-knocking-unavailable').textContent).toBe('Doors are being set up. Knocking is not available right now.');
    expect(card.querySelector('[data-testid="door-knock"]')).toBeNull();
    expect(card.querySelector('[data-testid="door-connect"]')).toBeNull();
    expect(net.calls.some((c) => c.url.includes('/challenge'))).toBe(false);
  });

  it('R8-b knocking available: the Knock button, no note', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()], true)));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    expect(await screen.findByRole('button', { name: 'Knock on Front gate' })).toBeTruthy();
    expect(screen.queryByTestId('door-knocking-unavailable')).toBeNull();
  });

  it('R8-c a 503 attestation_unavailable answer to a knock shows the same plain line', async () => {
    as(FAKE_STRANGER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', doorPath('challenge'), fail(503, 'Door visits cannot be server-signed right now, so knocking is unavailable', 'attestation_unavailable'));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('door-knock'));
    expect((await screen.findByTestId('door-answer')).textContent).toBe('Doors are being set up. Knocking is not available right now.');
  });

  it('R8-d a signed log row says "Signed by the server (key …)" (not green); an unsigned one does not; the disclosure names the keys file', async () => {
    const signed = signRows(visitLog(2));
    const rows = [signed[0], { ...signed[1], serverSig: null, serverKid: null }];
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    net.on('GET', /\/log/, logRoute(() => rows));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    const logRows = await waitFor(() => {
      const r = screen.getAllByTestId('door-log-row');
      expect(r).toHaveLength(2);
      return r;
    });
    // Newest first: #2 (unsigned here), then #1 (signed).
    expect(logRows[0].querySelector('[data-testid="door-log-server-signed"]')).toBeNull();
    const line = logRows[1].querySelector('[data-testid="door-log-server-signed"]')!;
    expect(line.textContent).toBe(`Signed by the server (key ${signed[0].serverKid})`);
    expect(line.className).not.toMatch(/ok|success|green/);
    expect(logRows[1].querySelector('[data-testid="door-log-keys-line"]')!.textContent).toContain('/.well-known/door-keys.json');
  });
});

describe('R9 the Signature disclosure carries what a stranger needs', () => {
  it('R9-4 the full entry hash and the server signature, each with a copy button', async () => {
    const rows = signRows(visitLog(1));
    as(FAKE_OWNER);
    net.on('GET', listPath(), ok(listData([doorRecord()])));
    net.on('POST', '/api/v1/session/start', ok({ message: 'session message' }));
    net.on('POST', '/api/v1/session/verify', ok({ token: TOKEN, verifiedBlocks: [HEIGHT] }));
    net.on('GET', /\/log/, logRoute(() => rows));
    render(<DoorsSection height={HEIGHT} owner={OWNER} />);
    fireEvent.click(await screen.findByTestId('doors-verify'));
    const row = await waitFor(() => screen.getByTestId('door-log-row'));
    expect(row.querySelector('[data-testid="door-log-entry-hash"]')!.textContent).toBe(rows[0].entryHash);
    expect(row.querySelector('[data-testid="door-log-server-sig"]')!.textContent).toBe(rows[0].serverSig);
    const names = [...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(expect.arrayContaining(['Copy entry hash', 'Copy server signature']));
  });
});
