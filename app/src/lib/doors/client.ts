/**
 * Browser helpers for the Doors section of the block page. They call the five
 * door routes (PR 337) and the existing session routes, and turn each answer
 * into a small result the UI can show as it is. No optimistic state: every
 * result below is what the server said, or that it could not be reached.
 *
 * Types only from ./types, so nothing server-side loads in the browser.
 */

import type { DoorAuthMethod, DoorChallengeData, DoorReceipt, DoorVisitLogEntry, PublicDoor } from './types';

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

/** `bc1qfake…0001`: enough to tell wallets apart, never the whole address on screen. */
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

function errorText(res: Response, body: Envelope<unknown> | null): string {
  return typeof body?.error === 'string' && body.error ? body.error : `The server answered HTTP ${res.status}.`;
}

function isDisabled(res: Response, body: Envelope<unknown> | null): boolean {
  return res.status === 503 && body?.code === 'doors_disabled';
}

const NETWORK = 'The server could not be reached. Nothing changed.';

// ── List ──────────────────────────────────────────────────────────────────

export type DoorListResult =
  | { kind: 'ok'; doors: PublicDoor[] }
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
  return { kind: 'ok', doors: Array.isArray(body.data.doors) ? body.data.doors : [] };
}

// ── Knock: challenge, signature, open ─────────────────────────────────────

export type KnockResult =
  | { kind: 'opened'; authMethod: DoorAuthMethod; receipt: DoorReceipt; knockMessage: string; signature: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export async function knock(input: {
  height: number;
  doorId: string;
  visitorAddress: string;
  signMessage: (message: string) => Promise<string>;
}): Promise<KnockResult> {
  const { height, doorId, visitorAddress, signMessage } = input;

  let chRes: Response;
  try {
    chRes = await fetch(doorsPath(height, doorId, 'challenge'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorAddress }),
    });
  } catch {
    return { kind: 'error', message: NETWORK };
  }
  const ch = await readJson<DoorChallengeData>(chRes);
  if (isDisabled(chRes, ch)) return { kind: 'disabled' };
  if (!chRes.ok || !ch?.success || typeof ch.data?.knockMessage !== 'string') {
    return { kind: 'error', message: errorText(chRes, ch) };
  }
  const knockMessage = ch.data.knockMessage;

  let signature: string;
  try {
    signature = await signMessage(knockMessage);
  } catch (err) {
    const text = err instanceof Error ? err.message : '';
    return {
      kind: 'error',
      message: text ? `Your wallet did not sign: ${text}. The door did not change.` : 'Your wallet did not sign. The door did not change.',
    };
  }
  if (!signature) return { kind: 'error', message: 'Your wallet returned no signature. The door did not change.' };

  let openRes: Response;
  try {
    openRes = await fetch(doorsPath(height, doorId, 'open'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorAddress, knockMessage, visitorSignature: signature }),
    });
  } catch {
    return { kind: 'error', message: NETWORK };
  }
  const open = await readJson<{ open: boolean; authMethod: DoorAuthMethod; receipt: DoorReceipt }>(openRes);
  if (isDisabled(openRes, open)) return { kind: 'disabled' };
  if (openRes.status === 403 && open?.code === 'door_denied') {
    return { kind: 'refused', reason: typeof open.error === 'string' ? open.error : '' };
  }
  if (openRes.ok && open?.success && open.data?.open === true && open.data.receipt) {
    return { kind: 'opened', authMethod: open.data.authMethod, receipt: open.data.receipt, knockMessage, signature };
  }
  return { kind: 'error', message: errorText(openRes, open) };
}

// ── Owner: verified session, create, log ──────────────────────────────────

export type SessionResult = { kind: 'ok'; token: string } | { kind: 'error'; message: string };

/**
 * The account page's verify flow (session/start, one signature, session/verify),
 * scoped to this one block. The token stays in the page's memory only.
 */
export async function startBlockSession(input: {
  height: number;
  walletAddress: string;
  signMessage: (message: string) => Promise<string>;
}): Promise<SessionResult> {
  const { height, walletAddress, signMessage } = input;
  try {
    const start = await fetch('/api/v1/session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress }),
    });
    const startBody = await readJson<{ message: string }>(start);
    if (!start.ok || !startBody?.success || typeof startBody.data?.message !== 'string') {
      return { kind: 'error', message: errorText(start, startBody) };
    }
    let signature: string;
    try {
      signature = await signMessage(startBody.data.message);
    } catch (err) {
      const text = err instanceof Error ? err.message : '';
      return { kind: 'error', message: text ? `Your wallet did not sign: ${text}` : 'Your wallet did not sign.' };
    }
    const res = await fetch('/api/v1/session/verify', {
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
    if (!res.ok || !body?.success || typeof body.data?.token !== 'string') {
      return { kind: 'error', message: errorText(res, body) };
    }
    if (!(body.data.verifiedBlocks ?? []).includes(height)) {
      return { kind: 'error', message: `Bitcoin did not confirm this wallet holds block ${height}.` };
    }
    return { kind: 'ok', token: body.data.token };
  } catch {
    return { kind: 'error', message: NETWORK };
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
  const body = await readJson<PublicDoor>(res);
  if (isDisabled(res, body)) return { kind: 'disabled' };
  if (res.status === 401 || res.status === 403) return { kind: 'unauthorized', message: errorText(res, body) };
  if (!res.ok || !body?.success || !body.data) return { kind: 'error', message: errorText(res, body) };
  const d = body.data;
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

export type LogResult =
  | { kind: 'ok'; logs: DoorVisitLogEntry[]; chainValid: boolean }
  | { kind: 'unauthorized'; message: string }
  | { kind: 'disabled' }
  | { kind: 'error'; message: string };

export async function fetchDoorLog(input: { height: number; doorId: string; token: string }): Promise<LogResult> {
  let res: Response;
  try {
    res = await fetch(`${doorsPath(input.height, input.doorId, 'log')}?limit=50`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${input.token}` },
    });
  } catch {
    return { kind: 'error', message: NETWORK };
  }
  const body = await readJson<{ enabled: boolean; logs: DoorVisitLogEntry[]; chainValid: boolean }>(res);
  if (res.status === 401 || res.status === 403) return { kind: 'unauthorized', message: errorText(res, body) };
  if (!res.ok || !body?.success || !body.data) return { kind: 'error', message: errorText(res, body) };
  if (body.data.enabled !== true) return { kind: 'disabled' };
  return { kind: 'ok', logs: Array.isArray(body.data.logs) ? body.data.logs : [], chainValid: body.data.chainValid === true };
}
