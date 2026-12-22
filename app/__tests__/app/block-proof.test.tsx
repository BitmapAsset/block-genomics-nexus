/**
 * @jest-environment jsdom
 */

/**
 * "Check it yourself" page (/block/<height>/proof). Fixtures come from the
 * loader's own pure functions (`resolveDeedOwnership`, `resolveOwnership`,
 * `generateGenome`), so every state here is one the server can produce:
 *   - each state's rows and labels (agreeing, one source, sources disagree,
 *     stale, registry behind, no deed, unclaimed, Bitcoin unreachable);
 *   - green only on the reducer's verified state, only on the holder row;
 *   - the genome command, run through node's crypto, gives the value shown;
 *   - copy buttons copy the exact command; one [data-primary];
 *   - the deed card links here only with the flag on; unmined heights 404.
 */

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));

const mockAboveTip = jest.fn();
jest.mock('@/lib/block-summary', () => ({ isAboveTip: (h: number) => mockAboveTip(h) }));
class NotFound extends Error {}
jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('NEXT_NOT_FOUND');
  },
}));

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, fireEvent, render } from '@testing-library/react';
import ProofPage, { generateMetadata } from '@/app/(site)/block/[height]/proof/page';
import ProofView from '@/app/(site)/block/[height]/proof/proof-view';
import CheckIt from '@/app/(site)/block/[height]/proof/check-it';
import { proofRows, isBitcoinAddress, type ProofRow } from '@/app/(site)/block/[height]/proof/proof-rows';
import { showProofLink } from '@/app/(site)/block/[height]/proof/proof-flag';
import DeedCard from '@/app/(site)/block/[height]/deed-card';
import { deedStatus } from '@/app/(site)/block/[height]/deed-status';
import { resolveDeedOwnership, resolveOwnership, type BlockOwnership, type BlockPageData } from '@/lib/blockPageData';
import type { BlockGuardianView } from '@/lib/blockGuardian';
import type { CanonicalDeed } from '@/lib/onchain/deed';
import type { QuorumReason } from '@/lib/onchain/owner-freshness';
import { generateGenome } from '@/lib/genome-utils';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const HEIGHT = 720143;
const DEED = '314c9f1602a18b54feecc0eca8e5724eea938b57f53df1921743dfb5b5152de5i0';
const BLOCK_HASH = '00000000000000000009c7198c5f2f2f798a15212a6166efc35403bbf6859edf';
// Made-up strings already used in __tests__ that pass the strict bech32 pattern (no b, i, o, 1 after bc1).
const HOLDER = 'bc1pseller0000000000000000000000000000000000';
const BUYER = 'bc1pstranger000000000000000000000000000000000';
const OUT_TX = 'ab'.repeat(32);
const SOURCES = ['esplora:mempool.space', 'esplora:blockstream.info'];
const iso = (ms: number) => new Date(ms).toISOString();

const canonical: CanonicalDeed = {
  height: HEIGHT,
  inscriptionId: DEED,
  ruleId: 'test-rule',
  verdict: 'canonical',
  resolvedAt: iso(NOW),
  source: 'pin',
};

interface Opts {
  record: string | null;
  holder: string | null;
  heldAt: number;
  satpoint: string | null;
  chain: 'ok' | 'unavailable';
  reason: QuorumReason;
  checkedAt: number;
  lastVerifiedOwner: string | null;
}

function owned(over: Partial<Opts> = {}): BlockOwnership {
  const o: Opts = {
    record: HOLDER,
    holder: HOLDER,
    heldAt: NOW - 60_000,
    satpoint: `${OUT_TX}:1:0`,
    chain: 'ok',
    reason: 'agreed',
    checkedAt: NOW - 60_000,
    lastVerifiedOwner: HOLDER,
    ...over,
  };
  return resolveDeedOwnership(
    { ownerAddress: o.record, inscriptionId: DEED },
    canonical,
    () => ({ address: o.holder, pending: false, checkedAt: iso(o.heldAt), ...(o.satpoint ? { satpoint: o.satpoint } : {}) }),
    () => ({
      chain: o.chain,
      checkedAt: iso(o.checkedAt),
      lastVerifiedAt: o.lastVerifiedOwner ? iso(o.heldAt) : null,
      unavailableSince: o.chain === 'unavailable' ? iso(o.checkedAt) : null,
      quorumReason: o.reason,
      lastVerifiedOwner: o.lastVerifiedOwner,
      sources: SOURCES,
    }),
  );
}

const chain = {
  height: HEIGHT,
  hash: BLOCK_HASH,
  timestamp: 1643005950,
  txCount: 3,
  size: 1000,
  genome: generateGenome(BLOCK_HASH).sequence,
};

function pageData(ownership: BlockOwnership, over: Partial<BlockPageData> = {}): BlockPageData {
  return {
    height: HEIGHT,
    claimed: true,
    label: null,
    ownership,
    objects: [],
    objectCount: 0,
    parcels: [],
    parcelCount: 0,
    experiences: [],
    experienceCount: 0,
    chain,
    market: null,
    degraded: false,
    ...over,
  };
}

const noGuardian: BlockGuardianView = { guardian: null, handle: null, degraded: false };

function view(data: BlockPageData) {
  const status = data.claimed ? deedStatus(data.ownership, NOW) : null;
  const rows = proofRows(data, noGuardian, status);
  const html = renderToStaticMarkup(<ProofView data={data} guardian={noGuardian} status={status} />);
  return { status, rows, html };
}

const labels = (rows: ProofRow[]) => Object.fromEntries(rows.map((r) => [r.id, r.label]));
const row = (rows: ProofRow[], id: ProofRow['id']) => rows.find((r) => r.id === id) as ProofRow;
const count = (s: string, needle: string) => s.split(needle).length - 1;

function expectNoGreen(html: string) {
  expect(html).not.toContain('data-tone="ok"');
  expect(html).not.toContain('text-ok-text');
  expect(html).not.toContain('bg-success');
  expect(html.toLowerCase()).not.toContain('#2ee59d');
}

const STATES: Array<[string, () => BlockPageData]> = [
  ['agreeing', () => pageData(owned())],
  ['one source', () => pageData(owned({ chain: 'unavailable', reason: 'one_source', checkedAt: NOW - 10_000 }))],
  ['sources disagree', () => pageData(owned({ chain: 'unavailable', reason: 'disputed', checkedAt: NOW - 10_000 }))],
  ['stale', () => pageData(owned({ heldAt: NOW - 20 * 60_000, checkedAt: NOW - 20 * 60_000 }))],
  ['registry behind', () => pageData(owned({ holder: BUYER, lastVerifiedOwner: BUYER }))],
  [
    'no deed',
    () =>
      pageData(
        resolveDeedOwnership(
          { ownerAddress: HOLDER, inscriptionId: null },
          { ...canonical, inscriptionId: null, verdict: 'none', source: 'resolver' },
          () => ({ address: null, pending: false }),
          () => ({ chain: 'unchecked', checkedAt: null, lastVerifiedAt: null, unavailableSince: null }),
        ),
      ),
  ],
  ['unclaimed', () => pageData(resolveOwnership(null, null), { claimed: false })],
  ['bitcoin unreachable for block facts', () => pageData(resolveOwnership(null, null), { claimed: false, chain: null })],
];

describe('proof page rows and labels', () => {
  it('claimed and agreeing: every row with its label, holder green from two sources', () => {
    const { status, rows, html } = view(pageData(owned()));
    expect(status?.key).toBe('verified');
    expect(labels(rows)).toEqual({
      block: 'on-bitcoin',
      'deed-text': 'on-bitcoin',
      'deed-first': 'site-record',
      holder: 'two-sources',
      genome: 'computed',
      record: 'site-record',
      guardian: 'site-record',
    });
    const holder = row(rows, 'holder');
    expect(holder.value).toBe(HOLDER);
    expect(holder.tone).toBe('verified');
    expect(holder.detail).toContain('mempool.space and blockstream.info agreed at 2026-12-14 11:59 UTC');
    expect(row(rows, 'record').detail).toContain('Matches');
    expect(count(html, 'data-tone="ok"')).toBe(1);
    expect(html).toMatch(/data-testid="proof-row-holder"[^>]*data-tone="verified"/);
  });

  it('the holder row checks the output on both hosts and says what "spent":true means', () => {
    const holder = row(view(pageData(owned())).rows, 'holder');
    const commands = holder.checks.flatMap((c) => (c.kind === 'command' ? [c] : []));
    expect(commands.map((c) => c.command)).toEqual([
      `curl -s https://mempool.space/api/address/${HOLDER}/utxo | grep -o '"txid":"${OUT_TX}","vout":1'`,
      `curl -s https://blockstream.info/api/address/${HOLDER}/utxo | grep -o '"txid":"${OUT_TX}","vout":1'`,
      `curl -s https://mempool.space/api/tx/${OUT_TX}/outspend/1`,
      `curl -s https://blockstream.info/api/tx/${OUT_TX}/outspend/1`,
    ]);
    expect(commands[2].expect).toBe('{"spent":false}');
    expect(holder.note).toContain('belongs to this address and is unspent; that the deed sits in it is what our servers traced');
    expect(holder.note).toContain('"spent":true');
  });

  it('without a satpoint beside the holder, the holder row offers no command', () => {
    const holder = row(view(pageData(owned({ satpoint: null }))).rows, 'holder');
    expect(holder.label).toBe('two-sources');
    expect(holder.checks.every((c) => c.kind === 'link')).toBe(true);
  });

  it('one source only: no holder confirmed, last agreed holder, amber, never green', () => {
    const { status, rows, html } = view(STATES[1][1]());
    expect(status?.key).toBe('unreachable');
    const holder = row(rows, 'holder');
    expect(holder.label).toBe('site-record');
    expect(holder.tone).toBe('outage');
    expect(holder.value).toBe(HOLDER);
    expect(holder.detail).toContain('Only one Bitcoin source answered');
    expect(holder.detail).toContain('Last time two sources agreed (2026-12-14 11:59 UTC)');
    expectNoGreen(html);
  });

  it('two sources disagreeing: amber, says so, never green', () => {
    const { status, rows, html } = view(STATES[2][1]());
    expect(status?.key).toBe('holder-disputed');
    expect(row(rows, 'holder').detail).toContain('do not agree');
    expect(row(rows, 'holder').tone).toBe('outage');
    expectNoGreen(html);
  });

  it('stale agreement: last agreed holder with its time, neutral, never green', () => {
    const { status, rows, html } = view(STATES[3][1]());
    expect(status?.key).toBe('stale');
    const holder = row(rows, 'holder');
    expect(holder.label).toBe('site-record');
    expect(holder.tone).toBe('neutral');
    expect(holder.value).toBe(HOLDER);
    expect(holder.detail).toContain('out of date (2026-12-14 11:40 UTC)');
    expectNoGreen(html);
  });

  it('two sources agree on a holder the record does not have: neutral like the block page, record catching up', () => {
    const { status, rows, html } = view(STATES[4][1]());
    expect(status?.key).toBe('registry-behind');
    const holder = row(rows, 'holder');
    expect(holder.value).toBe(BUYER);
    expect(holder.label).toBe('two-sources');
    expect(holder.tone).toBe('neutral');
    expect(holder.detail).toContain("This site's record still names another address (record catching up).");
    const record = row(rows, 'record');
    expect(record.value).toBe(HOLDER);
    expect(record.tone).toBe('neutral');
    expect(record.detail).toContain('Record catching up');
    expectNoGreen(html);
  });

  it('no deed: says so, no holder row, never green', () => {
    const { rows, html } = view(STATES[5][1]());
    expect(rows.map((r) => r.id)).toEqual(['block', 'deed-first', 'genome', 'record', 'guardian']);
    expect(row(rows, 'deed-first').detail).toContain('found no 720143.bitmap inscription');
    expectNoGreen(html);
  });

  it('unclaimed: Bitcoin rows only plus the guardian line, nothing about a holder', () => {
    const { rows, html } = view(STATES[6][1]());
    expect(rows.map((r) => r.id)).toEqual(['block', 'deed-first', 'genome', 'guardian']);
    expect(row(rows, 'deed-first').detail).toContain('says nothing about who holds it on Bitcoin');
    expect(row(rows, 'deed-first').checks).toEqual([]);
    expectNoGreen(html);
  });

  it('Bitcoin unreachable for block facts: no hash or genome shown, the commands still work', () => {
    const { rows } = view(STATES[7][1]());
    expect(row(rows, 'block').value).toBeNull();
    const genome = row(rows, 'genome');
    expect(genome.value).toBeNull();
    expect(genome.checks).toEqual(
      ['https://mempool.space/api', 'https://blockstream.info/api'].map((h) => ({
        kind: 'command',
        command: `printf 'block-genomics:%s' "$(curl -fsS ${h}/block-height/${HEIGHT})" | shasum -a 256`,
        expect: 'the genome',
      })),
    );
  });

  it('database down: only the block and genome rows, the banner, and the limits', () => {
    const { rows, html } = view(pageData(resolveOwnership(null, null), { claimed: false, degraded: true }));
    expect(rows.map((r) => r.id)).toEqual(['block', 'genome']);
    expect(html).toContain('only the Bitcoin lines are shown');
    expect(html).not.toContain('Nobody has registered');
    expect(html).not.toContain('proof-row-guardian');
    expect(html).toContain('What this page cannot prove');
    expectNoGreen(html);
  });

  it('block time and deed checks: both hosts, exact output, and what the text command does not prove', () => {
    const rows = view(pageData(owned())).rows;
    const block = row(rows, 'block').checks.flatMap((c) => (c.kind === 'command' ? [c.command] : []));
    expect(block.filter((c) => c.includes('"timestamp"'))).toHaveLength(2);
    expect(block.some((c) => c.startsWith('curl -s https://blockstream.info/api/block/'))).toBe(true);
    const deed = row(rows, 'deed-text');
    const status = deed.checks.flatMap((c) => (c.kind === 'command' && c.command.includes('/status') ? [c] : []));
    expect(status).toHaveLength(2);
    for (const s of status) {
      expect(s.command.endsWith(`| grep -o '"confirmed":true'`)).toBe(true);
      expect(s.expect).toBe('"confirmed":true');
    }
    expect(deed.note).toContain('is inside the transaction');
    expect(deed.note).toContain('what an ordinals explorer does');
    expect(deed.checks.some((c) => c.kind === 'link' && c.href.startsWith('https://ordinals.com/inscription/'))).toBe(true);
  });

  const HOSTILE = ['$(touch pwned)', '`id`', ';rm -rf ~', ' a b', "'q'", '"q"'];

  it.each(HOSTILE)('a hostile inscription id (%s) never reaches a command or link', (bad) => {
    const id = `${'ab'.repeat(32)}i0${bad}`;
    const data = pageData(
      resolveDeedOwnership(
        { ownerAddress: HOLDER, inscriptionId: id },
        { ...canonical, inscriptionId: id },
        () => ({ address: HOLDER, pending: false, checkedAt: iso(NOW - 60_000), satpoint: `${OUT_TX}:1:0` }),
        () => ({ chain: 'ok', checkedAt: iso(NOW - 60_000), lastVerifiedAt: iso(NOW - 60_000), unavailableSince: null, quorumReason: 'agreed', lastVerifiedOwner: HOLDER, sources: SOURCES }),
      ),
    );
    const rows = view(data).rows;
    expect(row(rows, 'deed-text').value).toBe(id);
    for (const r of rows) for (const c of r.checks) expect(c.kind === 'command' ? c.command : c.href).not.toContain(bad);
  });

  it.each(HOSTILE)('a hostile holder address (%s) never reaches a command', (bad) => {
    const address = `bc1pseller${bad}`;
    expect(isBitcoinAddress(address)).toBe(false);
    const rows = view(pageData(owned({ record: address, holder: address, lastVerifiedOwner: address }))).rows;
    const holder = row(rows, 'holder');
    expect(holder.value).toBe(address);
    expect(holder.checks.every((c) => c.kind === 'link')).toBe(true);
    for (const r of rows) for (const c of r.checks) expect(c.kind === 'command' ? c.command : c.href).not.toContain(bad);
  });

  it('a hostile block hash never reaches a command', () => {
    const bad = `${'0'.repeat(60)}$(id)`;
    const rows = view(pageData(owned(), { chain: { ...chain, hash: bad } })).rows;
    for (const r of rows) for (const c of r.checks) if (c.kind === 'command') expect(c.command).not.toContain('$(id)');
  });

  it.each(STATES)('%s: every Bitcoin and two-source row has something to check, one [data-primary]', (_n, make) => {
    const { rows, html } = view(make());
    for (const r of rows) {
      if (r.label === 'on-bitcoin' || r.label === 'two-sources' || r.label === 'computed') {
        expect(r.checks.length).toBeGreaterThan(0);
      }
    }
    expect(count(html, 'data-primary=""')).toBe(1);
    expect(html).toContain('What this page cannot prove');
    expect(html).not.toMatch(/trustless|unhackable|verified forever|whitepaper/i);
  });
});

// Integration browser check 2026-12-14 (D1): at 360 px the holder note's 64-hex txid widened the page to 520 px.
describe('long tokens wrap inside their box', () => {
  const WRAP = '[overflow-wrap:anywhere]';
  const parse = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const classOf = (el: Element) => el.getAttribute('class') ?? '';

  it('every text element in the proof view and the disclosure has a break rule (source)', () => {
    const dir = join(process.cwd(), 'src/app/(site)/block/[height]/proof');
    for (const file of ['proof-view.tsx', 'check-it.tsx']) {
      const src = readFileSync(join(dir, file), 'utf8');
      const tags = Array.from(src.matchAll(/<(p|h1|h2|dd|ul|code)\b[^>]*?className="([^"]*)"/g));
      expect(tags.length).toBeGreaterThan(0);
      for (const [, tag, cls] of tags) {
        expect(`${file} <${tag}> ${cls}`).toMatch(/break-all|\[overflow-wrap:anywhere\]/);
      }
    }
  });

  it.each(STATES)('%s: every title, detail, note, value, command and output carries a wrapping class', (_n, make) => {
    const doc = parse(view(make()).html);
    const prose = doc.querySelectorAll('[data-testid="proof-title"], [data-testid="proof-detail"], [data-testid="check-note"]');
    expect(prose.length).toBeGreaterThan(0);
    prose.forEach((el) => expect(classOf(el)).toContain(WRAP));
    doc.querySelectorAll('[data-testid="proof-value"], [data-testid="check-expect"], code[data-command]').forEach((el) =>
      expect(classOf(el)).toContain('break-all'),
    );
  });

  it('the longest real values (64-hex txid, 62-char bech32m address) sit in wrapping boxes', () => {
    const LONG = `bc1p${'q'.repeat(58)}`; // made-up 62-character bech32m shape
    expect(LONG).toHaveLength(62);
    expect(isBitcoinAddress(LONG)).toBe(true);
    const txid = 'cd'.repeat(32);
    const doc = parse(
      view(pageData(owned({ record: LONG, holder: LONG, lastVerifiedOwner: LONG, satpoint: `${txid}:1:0` }))).html,
    );
    const holder = doc.querySelector('[data-testid="proof-row-holder"]') as Element;
    const note = holder.querySelector('[data-testid="check-note"]') as Element;
    expect(note.textContent).toContain(`${txid}:1`);
    expect(classOf(note)).toContain(WRAP);
    const value = holder.querySelector('[data-testid="proof-value"]') as Element;
    expect(value.textContent).toBe(LONG);
    expect(classOf(value)).toContain('break-all');
    const commands = Array.from(holder.querySelectorAll('code[data-command]'));
    expect(commands.some((c) => (c.textContent ?? '').includes(LONG))).toBe(true);
    commands.forEach((c) => expect(classOf(c)).toContain('break-all'));
    const record = doc.querySelector('[data-testid="proof-row-record"] [data-testid="proof-value"]') as Element;
    expect(record.textContent).toBe(LONG);
    expect(classOf(record)).toContain('break-all');
  });
});

describe('the genome command reproduces the value shown', () => {
  it('runs the command recipe through node crypto and gets the rendered genome', () => {
    const { rows, html } = view(pageData(owned()));
    const genome = row(rows, 'genome');
    const check = genome.checks[0];
    if (check.kind !== 'command') throw new Error('expected a command');
    const m = /^printf 'block-genomics:%s' ([0-9a-f]{64}) \| shasum -a 256$/.exec(check.command);
    expect(m).not.toBeNull();
    const computed = createHash('sha256').update(`block-genomics:${(m as RegExpExecArray)[1]}`).digest('hex');
    expect(genome.value).toBe(computed);
    expect(check.expect).toBe(`${computed}  -`);
    expect(html).toContain(computed);
    expect(genome.detail).toContain('Bitcoin does not store it');
  });
});

describe('copy buttons', () => {
  it('copy the exact command', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const holder = row(view(pageData(owned())).rows, 'holder');
    const commands = holder.checks.flatMap((c) => (c.kind === 'command' ? [c.command] : []));
    const { getAllByRole } = render(<CheckIt checks={holder.checks} note={holder.note} />);
    const buttons = getAllByRole('button', { name: 'Copy command' });
    expect(buttons).toHaveLength(commands.length);
    for (const b of buttons) {
      await act(async () => {
        fireEvent.click(b);
      });
    }
    expect(writeText.mock.calls.map((c) => c[0])).toEqual(commands);
  });
});

describe('link from the block page', () => {
  const saved = process.env.NEXT_PUBLIC_PROOF_PAGE;
  afterEach(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_PROOF_PAGE;
    else process.env.NEXT_PUBLIC_PROOF_PAGE = saved;
  });

  it('is off by default and on with ?proof=1 or the build flag', () => {
    delete process.env.NEXT_PUBLIC_PROOF_PAGE;
    expect(showProofLink(undefined)).toBe(false);
    expect(showProofLink({})).toBe(false);
    expect(showProofLink({ proof: '0' })).toBe(false);
    expect(showProofLink({ proof: '1' })).toBe(true);
    process.env.NEXT_PUBLIC_PROOF_PAGE = '1';
    expect(showProofLink(undefined)).toBe(true);
  });

  it('the proof page is noindex unless the build flag is on, and keeps its canonical', async () => {
    mockAboveTip.mockResolvedValue(false);
    delete process.env.NEXT_PUBLIC_PROOF_PAGE;
    const off = await generateMetadata({ params: Promise.resolve({ height: String(HEIGHT) }) });
    expect(off.robots).toEqual({ index: false, follow: false });
    expect(off.alternates?.canonical).toBe('/block/720143/proof');
    process.env.NEXT_PUBLIC_PROOF_PAGE = '1';
    const on = await generateMetadata({ params: Promise.resolve({ height: String(HEIGHT) }) });
    expect(on.robots).toBeUndefined();
    expect(on.alternates?.canonical).toBe('/block/720143/proof');
  });

  it('the deed card shows the link only when asked', () => {
    const data = pageData(owned());
    const status = deedStatus(data.ownership, NOW);
    expect(renderToStaticMarkup(<DeedCard data={data} status={status} now={NOW} />)).not.toContain('deed-proof-link');
    const on = renderToStaticMarkup(<DeedCard data={data} status={status} now={NOW} proofLink />);
    expect(on).toContain('href="/block/720143/proof"');
  });
});

describe('unmined height', () => {
  it('is a 404 like the block page', async () => {
    mockAboveTip.mockResolvedValue(true);
    await expect(ProofPage({ params: Promise.resolve({ height: '999999999' }) })).rejects.toBeInstanceOf(NotFound);
  });

  it('metadata is a 404 too (same tip check as the block page)', async () => {
    mockAboveTip.mockResolvedValue(true);
    await expect(generateMetadata({ params: Promise.resolve({ height: '900000' }) })).rejects.toBeInstanceOf(NotFound);
  });
});
