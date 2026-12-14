/**
 * Browser helpers for the Doors section of the block page. They call the door
 * routes (PR 337) and the existing session routes, and turn each answer into a
 * small result the UI can show as it is. No optimistic state: every result
 * below is what the server said, or that it could not be reached.
 *
 * Type-only imports from ./server and ./types (erased at build), so the
 * response shapes here are the server's own and tsc catches any drift.
 */

import type { DoorChallengeData, DoorVisitLogEntry, OwnerDoor, PublicDoor } from './types';
import type { DoorLogPageData, OpenDoorSuccessData } from './server';
import { DOOR_GENESIS_PREV_HASH } from './types';

/** A step stopped because the caller aborted (wallet changed, card gone, block changed). Never shown. */
export type Aborted = { kind: 'aborted' };
const ABORTED: Aborted = { kind: 'aborted' };
const isAbort = (signal: AbortSignal | undefined, err?: unknown) =>
  signal?.aborted === true || (err instanceof Error && err.name === 'AbortError');

/** The UI flag: on when built with NEXT_PUBLIC_DOORS_UI=1, or for one visit with `?doors=1`. Off by default. */
export function doorsUiFlagOn(search: string, env: string | undefined = process.env.NEXT_PUBLIC_DOORS_UI): boolean {
  if (env === '1') return true;
  try {
    return new URLSearchParams(search).get('doors') === '1';
  } catch {
    return false;
  }
}

export function doorsPath(height: number, doorId?: string, tail?: 'challenge' | 'open' | 'log'): string {
  let p = `/api/v1/blocks/${height}/doors`;
  if (doorId) p += `/${encodeURIComponent(doorId)}`;
  if (tail) p += `/${tail}`;
  return p;
}

/** `bc1qfake…0001`: enough to tell wallets apart at a glance. */
export function shortAddress(address: string): string {
  return address.length <= 14 ? address : `${address.slice(0, 8)}…${address.slice(-4)}`;
}

/** "2026-12-17 09:30 UTC": the same on every screen and in every test. */
export function logTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

interface Envelope<T> {
  success?: boolean;
  data?: T;
  error?: string;
  code?: string;
}

async function readJson<T>(res: Response): Promise<Envelope<T> | null> {
  try {
    return (await res.json()) as Envelope<T>;
  } catch {
    return null;
  }
}

function retryAfterSeconds(res: Response): number | null {
  try {
    const raw = res.headers?.get?.('Retry-After');
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
  } catch {
    return null;
  }
}

/** Shown instead of Knock while the server cannot sign visits (no attestation key yet). */
export const KNOCKING_UNAVAILABLE_LINE = 'Doors are being set up. Knocking is not available right now.';

function errorText(res: Response, body: Envelope<unknown> | null): string {
  if (body?.code === 'attestation_unavailable') return KNOCKING_UNAVAILABLE_LINE;
  if (res.status === 429) {
    const s = retryAfterSeconds(res);
    return s ? `Too many tries in a short time. Wait ${s} seconds and try again.` : 'Too many tries in a short time. Wait a moment and try again.';
  }
  return typeof body?.error === 'string' && body.error ? body.error : `The server answered HTTP ${res.status}.`;
}

function isDisabled(res: Response, body: Envelope<unknown> | null): boolean {
  return res.status === 503 && body?.code === 'doors_disabled';
}

const NETWORK = 'The server could not be reached. Nothing changed.';
const UNREADABLE = "The server's answer could not be read. The door did not change.";

// ── List ──────────────────────────────────────────────────────────────────

export type DoorListResult =
  | { kind: 'ok'; doors: PublicDoor[]; knockingAvailable: boolean }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export async function listDoors(height: number): Promise<DoorListResult> {
  let res: Response;
  try {
    res = await fetch(doorsPath(height), { headers: { Accept: 'application/json' } });
  } catch {
    return { kind: 'error', message: NETWORK };
  }
  const body = await readJson<{ enabled: boolean; doors: PublicDoor[] }>(res);
  if (isDisabled(res, body)) return { kind: 'disabled' };
  if (!res.ok || !body?.success || !body.data) return { kind: 'error', message: errorText(res, body) };
  if (body.data.enabled !== true) return { kind: 'disabled' };
  const doors = Array.isArray(body.data.doors) ? body.data.doors.filter((d) => typeof d?.id === 'string') : [];
  // Only an explicit false turns knocking off; the field is set by every server that has it.
  return { kind: 'ok', doors, knockingAvailable: (body.data as { knockingAvailable?: unknown }).knockingAvailable !== false };
}

// ── Knock: challenge, signature, open ─────────────────────────────────────

export type KnockPhase = 'asking' | 'signing' | 'checking';

export type KnockResult =
  | {
      kind: 'opened';
      authMethod: OpenDoorSuccessData['authMethod'];
      receipt: OpenDoorSuccessData['receipt'];
      knockMessage: string;
      signature: string;
    }
  | { kind: 'refused'; reason: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string }
  | Aborted;

/** Only a 200 carrying a receipt that records this visit as allowed counts as open. */
function isOpenAnswer(res: Response, body: Envelope<OpenDoorSuccessData> | null): body is Envelope<OpenDoorSuccessData> & { data: OpenDoorSuccessData } {
  const d = body?.data;
  const r = d?.receipt;
  return (
    res.status === 200 &&
    body?.success === true &&
    d?.open === true &&
    !!r &&
    r.decision === 'allow' &&
    typeof r.entryHash === 'string' &&
    typeof r.prevHash === 'string' &&
    typeof r.occurredAt === 'string' &&
    typeof r.visitorAddress === 'string' &&
    Number.isInteger(r.seq)
  );
}

export async function knock(input: {
  height: number;
  doorId: string;
  visitorAddress: string;
  signMessage: (message: string) => Promise<string>;
  onPhase?: (phase: KnockPhase) => void;
  /** Aborted when the wallet changes or the card goes away: no wallet prompt and no POST after that. */
  signal?: AbortSignal;
}): Promise<KnockResult> {
  const { height, doorId, visitorAddress, signMessage, onPhase, signal } = input;

  if (signal?.aborted) return ABORTED;
  onPhase?.('asking');
  let chRes: Response;
  try {
    chRes = await fetch(doorsPath(height, doorId, 'challenge'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorAddress }),
      signal,
    });
  } catch (err) {
    return isAbort(signal, err) ? ABORTED : { kind: 'error', message: NETWORK };
  }
  if (signal?.aborted) return ABORTED;
  const ch = await readJson<DoorChallengeData>(chRes);
  if (isDisabled(chRes, ch)) return { kind: 'disabled' };
  if (!chRes.ok || !ch?.success || typeof ch.data?.knockMessage !== 'string') {
    return { kind: 'error', message: errorText(chRes, ch) };
  }
  const knockMessage = ch.data.knockMessage;

  if (signal?.aborted) return ABORTED;
  onPhase?.('signing');
  let signature: string;
  try {
    signature = await signMessage(knockMessage);
  } catch (err) {
    if (signal?.aborted) return ABORTED;
    const text = err instanceof Error ? err.message : '';
    return {
      kind: 'error',
      message: text ? `Your wallet did not sign: ${text}. The door did not change.` : 'Your wallet did not sign. The door did not change.',
    };
  }
  // A wallet change while the wallet prompt was open: the signature is for a wallet no longer here; do not post it.
  if (signal?.aborted) return ABORTED;
  if (!signature) return { kind: 'error', message: 'Your wallet returned no signature. The door did not change.' };

  onPhase?.('checking');
  let openRes: Response;
  try {
    openRes = await fetch(doorsPath(height, doorId, 'open'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorAddress, knockMessage, visitorSignature: signature }),
      signal,
    });
  } catch (err) {
    return isAbort(signal, err) ? ABORTED : { kind: 'error', message: NETWORK };
  }
  const open = await readJson<OpenDoorSuccessData>(openRes);
  if (isDisabled(openRes, open)) return { kind: 'disabled' };
  if (openRes.status === 403 && open?.code === 'door_denied') {
    return { kind: 'refused', reason: typeof open.error === 'string' ? open.error : '' };
  }
  if (isOpenAnswer(openRes, open)) {
    // Show the signature as the log holds it (the server's canonical base64), not the wallet's own spelling.
    const logged = open.data.receipt.visitorSignature;
    return {
      kind: 'opened',
      authMethod: open.data.authMethod,
      receipt: open.data.receipt,
      knockMessage,
      signature: typeof logged === 'string' && logged.length > 0 ? logged : signature,
    };
  }
  if (openRes.ok) return { kind: 'error', message: UNREADABLE };
  return { kind: 'error', message: errorText(openRes, open) };
}

// ── Owner: verified session, create, log ──────────────────────────────────

export type SessionResult = { kind: 'ok'; token: string } | { kind: 'error'; message: string } | Aborted;

/**
 * The account page's verify flow (session/start, one signature, session/verify),
 * scoped to this one block. The token stays in the page's memory only.
 * `signal`: aborted on a wallet or block change; no wallet prompt and no verify POST after that.
 */
export async function startBlockSession(input: {
  height: number;
  walletAddress: string;
  signMessage: (message: string) => Promise<string>;
  onPhase?: (phase: KnockPhase) => void;
  signal?: AbortSignal;
}): Promise<SessionResult> {
  const { height, walletAddress, signMessage, onPhase, signal } = input;
  if (signal?.aborted) return ABORTED;
  try {
    onPhase?.('asking');
    const start = await fetch('/api/v1/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress }),
      signal,
    });
    if (signal?.aborted) return ABORTED;
    const startBody = await readJson<{ message: string }>(start);
    if (!start.ok || !startBody?.success || typeof startBody.data?.message !== 'string') {
      return { kind: 'error', message: errorText(start, startBody) };
    }
    if (signal?.aborted) return ABORTED;
    onPhase?.('signing');
    let signature: string;
    try {
      signature = await signMessage(startBody.data.message);
    } catch (err) {
      if (signal?.aborted) return ABORTED;
      const text = err instanceof Error ? err.message : '';
      return { kind: 'error', message: text ? `Your wallet did not sign: ${text}` : 'Your wallet did not sign.' };
    }
    if (signal?.aborted) return ABORTED;
    if (!signature) return { kind: 'error', message: 'Your wallet returned no signature. Nothing was checked.' };
    onPhase?.('checking');
    const res = await fetch('/api/v1/session/verify', {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        walletAddress,
        message: startBody.data.message,
        signature,
        blocks: [height],
        label: `blockgenomics.io doors on block ${height}`,
      }),
    });
    const body = await readJson<{ token: string; verifiedBlocks?: number[] }>(res);
    if (signal?.aborted) return ABORTED;
    if (!res.ok || !body?.success || typeof body.data?.token !== 'string') {
      return { kind: 'error', message: errorText(res, body) };
    }
    if (!(body.data.verifiedBlocks ?? []).includes(height)) {
      return { kind: 'error', message: `Bitcoin did not confirm this wallet holds block ${height}.` };
    }
    return { kind: 'ok', token: body.data.token };
  } catch (err) {
    return isAbort(signal, err) ? ABORTED : { kind: 'error', message: NETWORK };
  }
}

export type CreateResult =
  | { kind: 'ok'; door: PublicDoor }
  | { kind: 'unauthorized'; message: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export async function createDoor(input: {
  height: number;
  token: string;
  parcelTxIndex: number;
  label: string;
}): Promise<CreateResult> {
  let res: Response;
  try {
    res = await fetch(doorsPath(input.height), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.token}` },
      body: JSON.stringify({ parcelTxIndex: input.parcelTxIndex, label: input.label }),
    });
  } catch {
    return { kind: 'error', message: NETWORK };
  }
  // POST /doors answers { success, data: { door: OwnerDoor } } (server.ts createParcelDoor).
  const body = await readJson<{ door: OwnerDoor }>(res);
  if (isDisabled(res, body)) return { kind: 'disabled' };
  if (res.status === 401 || res.status === 403) return { kind: 'unauthorized', message: errorText(res, body) };
  if (!res.ok || !body?.success) return { kind: 'error', message: errorText(res, body) };
  const d = body.data?.door;
  if (!d || typeof d.id !== 'string' || typeof d.label !== 'string' || !Number.isInteger(d.parcelTxIndex)) {
    return { kind: 'error', message: "The server's answer did not include the new door. Reload the page to see it." };
  }
  // Keep the public fields only; the owner view of the door is not needed on screen.
  return {
    kind: 'ok',
    door: {
      id: d.id,
      blockHeight: d.blockHeight,
      parcelTxIndex: d.parcelTxIndex,
      label: d.label,
      geometry: d.geometry,
      enabled: d.enabled,
      locked: d.locked,
    },
  };
}

/** How many of the newest visits the owner sees. */
export const LOG_SHOWN = 50;

export type LogResult =
  | {
      kind: 'ok';
      /** Newest first. */
      logs: DoorVisitLogEntry[];
      /** True when the page reaches the first visit (#1), i.e. it is the whole log. */
      wholeLog: boolean;
      /** The server's check of these rows and of the link to the row before them, plus seq/prevHash continuity here. */
      chainValid: boolean;
    }
  | { kind: 'unauthorized'; message: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string }
  | Aborted;

/** Newest-first rows must count down by one and each must name the next one's hash as its predecessor. */
function linksContinue(logs: DoorVisitLogEntry[]): boolean {
  const isHash = (h: unknown) => typeof h === 'string' && h.length > 0;
  for (let i = 0; i < logs.length; i++) {
    const row = logs[i];
    if (!isHash(row.entryHash) || !isHash(row.prevHash)) return false;
    // The first visit links to the genesis value, nothing else.
    if (row.seq === 1 && row.prevHash !== DOOR_GENESIS_PREV_HASH) return false;
    if (i + 1 < logs.length) {
      if (row.seq !== logs[i + 1].seq + 1) return false;
      if (row.prevHash !== logs[i + 1].entryHash) return false;
    }
  }
  return true;
}

/**
 * One request: the newest LOG_SHOWN visits, newest first (`order=desc`). The
 * server checks those rows and their link to the visit before them; the
 * client re-checks seq and prevHash continuity. Nothing older is read or
 * claimed. `signal` cancels it (card gone, a new knock, session dropped).
 */
export async function fetchDoorLog(input: {
  height: number;
  doorId: string;
  token: string;
  signal?: AbortSignal;
}): Promise<LogResult> {
  const { signal } = input;
  if (signal?.aborted) return ABORTED;
  let res: Response;
  try {
    res = await fetch(`${doorsPath(input.height, input.doorId, 'log')}?order=desc&limit=${LOG_SHOWN}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${input.token}` },
      signal,
    });
  } catch (err) {
    return isAbort(signal, err) ? ABORTED : { kind: 'error', message: NETWORK };
  }
  const body = await readJson<DoorLogPageData | { enabled: false; logs: never[]; chainValid: true }>(res);
  if (signal?.aborted) return ABORTED;
  if (res.status === 401 || res.status === 403) return { kind: 'unauthorized', message: errorText(res, body) };
  if (!res.ok || !body?.success || !body.data) return { kind: 'error', message: errorText(res, body) };
  if (body.data.enabled !== true) return { kind: 'disabled' };
  const logs = Array.isArray(body.data.logs) ? body.data.logs.slice(0, LOG_SHOWN) : [];
  const ordered = logs.every((e, i) => i === 0 || e.seq < logs[i - 1].seq);
  return {
    kind: 'ok',
    logs,
    // The whole log only when it runs from #1 up to the newest without a gap.
    wholeLog: logs.length === 0 || (logs[logs.length - 1].seq === 1 && logs[0].seq === logs.length),
    chainValid: body.data.chainValid === true && ordered && linksContinue(logs),
  };
}
