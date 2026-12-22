import { lastRecordedOwner, type BlockPageData } from '@/lib/blockPageData';
import type { BlockGuardianView } from '@/lib/blockGuardian';
import { formatChainTime, type DeedStatus } from '../deed-status';

/**
 * The rows of the "Check it yourself" page, decided in one pure function so
 * every label, value and command can be tested without rendering.
 *
 * Four labels, each a promise about how a reader can check the row:
 *   on-bitcoin   the value is in Bitcoin itself; any block explorer shows it.
 *   computed     worked out from Bitcoin data with a recipe printed here.
 *   two-sources  this server asked two independent hosts and they agreed.
 *   site-record  this site's own record; Bitcoin does not hold it.
 *
 * Colour comes from the block page's reducer (`deedStatus`), never from a rule
 * of its own: the holder row is green only on the reducer's `verified` state,
 * so this page is never greener than the block page. On `registry-behind` the
 * two sources agree (label "Two sources agree") but the row stays neutral and
 * says the site's record still names another address.
 *
 * Every value pasted into a copyable command is checked against a strict
 * pattern first (`isInscriptionId`, `isBlockHash`, `isBitcoinAddress`,
 * `isHeight`); a value that does not match is still shown as text, but no
 * command or link is built from it.
 */

export type ProofLabel = 'on-bitcoin' | 'computed' | 'two-sources' | 'site-record';

export const LABEL_TEXT: Record<ProofLabel, string> = {
  'on-bitcoin': 'On Bitcoin',
  computed: 'Computed from Bitcoin',
  'two-sources': 'Two sources agree',
  'site-record': 'Site record',
};

export const LABEL_MEANING: Record<ProofLabel, string> = {
  'on-bitcoin': 'Stored in Bitcoin itself. Any block explorer, or your own Bitcoin node, shows the same.',
  computed:
    'Worked out from Bitcoin data with a recipe this site publishes. Anyone can recompute it; Bitcoin itself does not store it.',
  'two-sources':
    'Our server asked two independent Bitcoin explorers and both gave the same answer. The time of that check is shown.',
  'site-record': "A row in this site's database. It is not on Bitcoin and you cannot check it there.",
};

export type ProofCheck =
  | { kind: 'command'; command: string; expect: string }
  | { kind: 'link'; href: string; text: string };

export type ProofTone = 'verified' | 'neutral' | 'outage';

export interface ProofRow {
  id: 'block' | 'deed-text' | 'deed-first' | 'holder' | 'genome' | 'record' | 'guardian';
  title: string;
  label: ProofLabel;
  /** The value the site claims; null when it has none to show. */
  value: string | null;
  /** One or two plain sentences: what the row says and where it comes from. */
  detail: string;
  /** Shown under the commands: what they prove and what they do not. */
  note?: string;
  checks: ProofCheck[];
  tone: ProofTone;
}

const HOSTS = ['https://mempool.space/api', 'https://blockstream.info/api'] as const;

export const isInscriptionId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}i\d+$/.test(v);
export const isBlockHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const isHeight = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** bech32 / bech32m (lowercase) or base58 mainnet. */
export const isBitcoinAddress = (v: unknown): v is string =>
  typeof v === 'string' && (/^bc1[ac-hj-np-z02-9]{11,87}$/.test(v) || /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(v));
const SATPOINT = /^([0-9a-f]{64}):(\d+):\d+$/;

/** `esplora:mempool.space` → `mempool.space`. */
export function hostName(source: string): string {
  return source.replace(/^[a-z]+:/i, '');
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const ordinalsLink = (id: string): ProofCheck[] =>
  isInscriptionId(id) ? [{ kind: 'link', href: `https://ordinals.com/inscription/${id}`, text: 'The inscription on ordinals.com' }] : [];

const verifyLink = (height: number): ProofCheck[] =>
  isHeight(height)
    ? [{ kind: 'link', href: `/api/v1/ownership/verify?blockHeight=${height}`, text: "This site's own answer (its record, not proof)" }]
    : [];

/** The genome commands: the block hash pasted in, or (no hash) fetched from each explorer. */
export function genomeChecks(height: number, blockHash: string | null, genome: string | null): ProofCheck[] {
  if (isBlockHash(blockHash)) {
    return [{ kind: 'command', command: `printf 'block-genomics:%s' ${blockHash} | shasum -a 256`, expect: genome ? `${genome}  -` : 'the genome' }];
  }
  if (!isHeight(height)) return [];
  return HOSTS.map((h) => ({
    kind: 'command' as const,
    command: `printf 'block-genomics:%s' "$(curl -fsS ${h}/block-height/${height})" | shasum -a 256`,
    expect: 'the genome',
  }));
}

function blockRow(data: BlockPageData): ProofRow {
  const c = data.chain;
  const hash = c && isBlockHash(c.hash) ? c.hash : null;
  const checks: ProofCheck[] = isHeight(data.height)
    ? HOSTS.map((h) => ({ kind: 'command' as const, command: `curl -s ${h}/block-height/${data.height}`, expect: hash ?? 'the block hash' }))
    : [];
  if (c && hash) {
    for (const h of HOSTS) {
      checks.push({ kind: 'command', command: `curl -s ${h}/block/${hash} | grep -o '"timestamp":[0-9]*'`, expect: `"timestamp":${c.timestamp}` });
    }
  }
  return {
    id: 'block',
    title: `Bitcoin block ${data.height}`,
    label: 'on-bitcoin',
    value: c ? c.hash : null,
    detail: c
      ? `Block hash (the block's fingerprint on Bitcoin), mined ${formatChainTime(new Date(c.timestamp * 1000).toISOString())} (Unix time ${c.timestamp}).`
      : 'Bitcoin explorers could not be reached for this block just now, so no hash is shown. The commands still work.',
    note: `These commands ask two public explorers, so they trust those explorers. Your own Bitcoin node is the stronger check: bitcoin-cli getblockhash ${data.height}.`,
    checks,
    tone: 'neutral',
  };
}

function deedRows(data: BlockPageData): ProofRow[] {
  const { ownership, height } = data;
  const id = ownership.deed?.verdict === 'canonical' ? ownership.deed.canonicalId : null;
  if (!id) {
    const verdict = ownership.deed?.verdict;
    const detail = !data.claimed
      ? `Nobody has registered ${height}.bitmap on this site. That says nothing about who holds it on Bitcoin.`
      : verdict === 'none'
        ? `This site's check found no ${height}.bitmap inscription on Bitcoin yet.`
        : verdict === 'disputed'
          ? 'Bitcoin sources do not agree on which inscription is the deed, so a person reviews it.'
          : 'The deed could not be worked out just now. Reload later to check again.';
    return [
      {
        id: 'deed-first',
        title: `The deed for ${height}.bitmap`,
        label: 'site-record',
        value: null,
        detail,
        checks: data.claimed ? verifyLink(height) : [],
        tone: verdict === 'disputed' ? 'outage' : 'neutral',
      },
    ];
  }
  const valid = isInscriptionId(id) && isHeight(height);
  const txid = id.replace(/i\d+$/, '');
  const text = `${height}.bitmap`;
  return [
    {
      id: 'deed-text',
      title: 'The deed inscription',
      label: 'on-bitcoin',
      value: id,
      detail: `An inscription is data written into a Bitcoin transaction. This one carries the text ${text}, and the transaction is confirmed in a Bitcoin block.`,
      note: valid
        ? `The first commands show the text ${text} is inside the transaction. Picking out the exact inscription (which one, at which index, and that its content is exactly that text) is what an ordinals explorer does.`
        : undefined,
      checks: valid
        ? [
            ...HOSTS.map((h) => ({
              kind: 'command' as const,
              command: `curl -s ${h}/tx/${txid}/hex | xxd -r -p | grep -a -o '${height}\\.bitmap'`,
              expect: text,
            })),
            ...HOSTS.map((h) => ({
              kind: 'command' as const,
              command: `curl -s ${h}/tx/${txid}/status | grep -o '"confirmed":true'`,
              expect: '"confirmed":true',
            })),
            ...ordinalsLink(id),
          ]
        : [],
      tone: 'neutral',
    },
    {
      id: 'deed-first',
      title: 'Why this one is the deed',
      label: 'site-record',
      value: null,
      detail: `Many inscriptions can carry the text ${text}. The deed is the first valid one revealed from block ${height} on: its content is exactly "${text}", nothing more. Later copies own nothing. Our servers applied that rule; the commands above cannot show that no earlier valid copy exists.`,
      note: 'You can list every inscription with this text on an ordinals explorer and compare the order yourself.',
      checks: [...ordinalsLink(id), ...verifyLink(height)],
      tone: 'neutral',
    },
  ];
}

function holderRow(data: BlockPageData, status: DeedStatus | null): ProofRow | null {
  const { ownership, height } = data;
  const id = ownership.deed?.verdict === 'canonical' ? ownership.deed.canonicalId : null;
  if (!id) return null;
  const key = status?.key ?? null;
  const live = (key === 'verified' || key === 'registry-behind') && ownership.onChainOwner !== null;

  if (live) {
    const address = ownership.onChainOwner as string;
    const names = (ownership.availability?.sources ?? []).map(hostName);
    const at = ownership.deed?.checkedAt;
    const checks: ProofCheck[] = [];
    const sp = isBitcoinAddress(address) && ownership.holderSatpoint ? SATPOINT.exec(ownership.holderSatpoint) : null;
    if (sp) {
      const [, txid, vout] = sp;
      for (const h of HOSTS) {
        checks.push({
          kind: 'command',
          command: `curl -s ${h}/address/${address}/utxo | grep -o '"txid":"${txid}","vout":${vout}'`,
          expect: `"txid":"${txid}","vout":${vout}`,
        });
      }
      for (const h of HOSTS) {
        checks.push({ kind: 'command', command: `curl -s ${h}/tx/${txid}/outspend/${vout}`, expect: '{"spent":false}' });
      }
    }
    checks.push(...ordinalsLink(id));
    return {
      id: 'holder',
      title: 'Who holds the deed now',
      label: 'two-sources',
      value: address,
      detail:
        (names.length >= 2 ? `${joinNames(names)} agreed` : 'Two sources agreed') +
        (at ? ` at ${formatChainTime(at)}` : '') +
        '. If two sources ever disagree, or only one answers, this site names no holder.' +
        (key === 'registry-behind' ? " This site's record still names another address (record catching up)." : ''),
      note: sp
        ? `Output ${sp[1]}:${sp[2]} belongs to this address and is unspent; that the deed sits in it is what our servers traced. You can follow the path from the first inscription hop by hop with any ordinals explorer. If a command shows "spent":true, the deed has moved since this check: reload the page.`
        : 'No command is offered for this check, only the explorer link. Reload the page later for the commands.',
      checks,
      tone: key === 'verified' ? 'verified' : 'neutral',
    };
  }

  // Stale: the holder shown is the last agreement, past its freshness window.
  const last = key === 'stale' ? ownership.onChainOwner : lastRecordedOwner(ownership);
  const lastAt =
    key === 'stale'
      ? ownership.deed?.checkedAt ?? ownership.availability?.lastVerifiedAt ?? null
      : ownership.availability?.lastVerifiedAt ?? null;
  const lastLine = last
    ? ` Last time two sources agreed${lastAt ? ` (${formatChainTime(lastAt)})` : ''} they named the address shown.`
    : '';
  const reason =
    key === 'holder-disputed'
      ? 'Bitcoin sources do not agree on the holder right now; a transfer may be confirming.'
      : key === 'checking'
        ? 'Checking Bitcoin now. Reload in a moment.'
        : key === 'stale'
          ? `The last check is out of date${lastAt ? ` (${formatChainTime(lastAt)})` : ''}. Reload to check again.`
          : ownership.availability?.quorumReason === 'one_source'
            ? 'Only one Bitcoin source answered, and one is not enough.'
            : 'Bitcoin sources could not be reached just now.';
  return {
    id: 'holder',
    title: 'Who holds the deed now',
    label: 'site-record',
    value: last,
    detail: `${reason} No holder is confirmed right now.${lastLine}`,
    checks: [...ordinalsLink(id), ...verifyLink(height)],
    tone: key === 'checking' || key === 'stale' ? 'neutral' : 'outage',
  };
}

function genomeRow(data: BlockPageData): ProofRow {
  return {
    id: 'genome',
    title: 'The block genome',
    label: 'computed',
    value: data.chain?.genome ?? null,
    detail:
      'A fingerprint this site works out from the block hash: SHA-256 (a standard one-way hash) of the text "block-genomics:" followed by the block hash. Bitcoin does not store it.',
    checks: genomeChecks(data.height, data.chain?.hash ?? null, data.chain?.genome ?? null),
    tone: 'neutral',
  };
}

function recordRow(data: BlockPageData, status: DeedStatus | null): ProofRow | null {
  const { ownership, height } = data;
  if (!data.claimed) return null;
  const detail =
    status?.key === 'verified'
      ? 'Matches the holder the two sources agree on.'
      : status?.key === 'registry-behind'
        ? 'Record catching up: this site still lists an earlier holder than the one Bitcoin sources agree on.'
        : 'Not compared with Bitcoin right now.';
  return {
    id: 'record',
    title: 'Holder in this site’s records',
    label: 'site-record',
    value: ownership.registeredOwner,
    detail,
    checks: isHeight(height) ? [{ kind: 'link', href: `/api/v1/blocks/${height}`, text: "This site's own record (not proof)" }] : [],
    tone: 'neutral',
  };
}

function guardianRow(view: BlockGuardianView): ProofRow {
  const g = view.guardian;
  return {
    id: 'guardian',
    title: 'Guardian',
    label: 'site-record',
    value: g ? g.name : null,
    detail: view.degraded
      ? 'The guardian record could not be read just now.'
      : g
        ? `An AI helper the holder set up on this site (status: ${g.status}). It lives in this site's database, not on Bitcoin.`
        : 'No guardian on record for this block.',
    checks: [],
    tone: 'neutral',
  };
}

export function proofRows(data: BlockPageData, guardian: BlockGuardianView, status: DeedStatus | null): ProofRow[] {
  // Database down: nothing the site records can be read, so only the Bitcoin lines.
  if (data.degraded) return [blockRow(data), genomeRow(data)];
  const rows: ProofRow[] = [blockRow(data), ...deedRows(data)];
  const holder = holderRow(data, status);
  if (holder) rows.push(holder);
  rows.push(genomeRow(data));
  const record = recordRow(data, status);
  if (record) rows.push(record);
  rows.push(guardianRow(guardian));
  return rows;
}

/** Plain-words limits, shown on every state. */
export const LIMITS: string[] = [
  'Bitcoin stores the deed inscription and the output that holds it. Everything else here is worked out or kept by this site.',
  "This site's servers do the tracing and the comparing. The commands let you repeat the last step yourself; they do not replace a full check with your own Bitcoin node and ordinals index.",
  "Which inscription counts as the deed, the guardian, and the holder in this site's records are site records.",
];
