'use client';

import { useEffect, useRef, useState } from 'react';
import { DoorClosed, DoorOpen, KeyRound, Wallet } from 'lucide-react';
import { useGlobalWallet } from '@/context/GlobalWalletContext';
import { openWalletModal } from '@/lib/open-wallet-modal';
import Chip from '@/components/ui/chip';
import { secondaryButton } from '@/components/ui/button';
import {
  createDoor,
  doorsUiFlagOn,
  fetchDoorLog,
  knock,
  listDoors,
  logTime,
  shortAddress,
  startBlockSession,
  KNOCKING_UNAVAILABLE_LINE,
  type DoorListResult,
  type KnockPhase,
  type KnockResult,
  type LogResult,
} from '@/lib/doors/client';
import type { DoorAuthMethod, DoorVisitLogEntry, PublicDoor } from '@/lib/doors/types';
import { MAX_LABEL_LENGTH } from '@/lib/doors/types';
import CopyButton from './copy-button';
import { isHolderWallet, type HolderOwner } from './holder-view';

/**
 * Doors on the block (PR 337's parcel doors, server-locked). Shown only with
 * the UI flag on (NEXT_PUBLIC_DOORS_UI=1 or `?doors=1`), only when the server
 * says doors are enabled, and only when the block has a door or the connected
 * wallet holds it. With the flag off it renders nothing and fetches nothing.
 *
 * Nothing here is optimistic: a door shows open only after the server answered
 * 200 with an "allow" receipt for the wallet connected now. Any wallet change
 * (switch, disconnect, reconnect) resets every door and drops the owner's
 * session; answers that arrive after such a change are discarded.
 * No `data-primary` here: the hero keeps the page's one main action.
 */

export const DOOR_CLAIM = (height: number) =>
  `Opens for the wallet that holds block ${height} on Bitcoin, or a wallet it has allowed, checked live. Every visit is logged.`;

const OPENED_LINE: Record<Exclude<DoorAuthMethod, 'denied'>, string> = {
  owner: 'Opened: you hold this block',
  allowlist: "Opened: the holder put your wallet on this door's list",
  owner_pass: 'Opened: you have a guest pass from the holder',
};

export const REFUSED_LINE = 'Refused: this door opens only for the holder or a wallet the holder allows';
export const REFUSED_LOGGED = 'Your signed knock was logged as refused.';

const VERIFY_PHASE_LINE: Record<KnockPhase, string> = {
  asking: 'Starting the check…',
  signing: 'Sign in your wallet…',
  checking: 'Checking with Bitcoin…',
};

/** Says exactly which visits were checked: the whole log, or only the newest ones shown. */
export function chainLine(count: number, wholeLog: boolean, valid: boolean): string {
  const which = wholeLog
    ? count === 1
      ? 'The only visit'
      : `All ${count} visits`
    : count === 1
      ? 'The newest visit'
      : `The newest ${count} visits`;
  const links = count === 1 ? 'its chain link' : 'their chain links';
  return `${which}; ${links} ${valid ? (count === 1 ? 'checks out' : 'check out') : count === 1 ? 'does not check out' : 'do not check out'}`;
}

const PHASE_LINE: Record<KnockPhase, string> = {
  asking: 'Knocking…',
  signing: 'Sign in your wallet…',
  checking: 'Checking with Bitcoin…',
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan';

const linkButton = `inline-flex min-h-[44px] items-center gap-2 text-[14.5px] font-medium text-accent-cyan hover:underline ${focusRing}`;

const field = `min-h-[44px] w-full rounded-xl border border-line-2 bg-black/30 px-3 text-[15px] text-text-1 placeholder:text-text-3 ${focusRing}`;

/** One string per wallet state: a switch, a disconnect or a reconnect each change it. */
function walletKeyOf(wallet: { isConnected: boolean; walletAddress: string | null }): string {
  return wallet.isConnected && wallet.walletAddress ? `on:${wallet.walletAddress}` : 'off';
}

export default function DoorsSection({ height, owner }: { height: number; owner: HolderOwner }) {
  const wallet = useGlobalWallet();
  // Read once in the browser; the server render and the first client render are both empty either way.
  const [flagOn] = useState(() => typeof window !== 'undefined' && doorsUiFlagOn(window.location.search));
  const [list, setList] = useState<DoorListResult | null>(null);
  const [added, setAdded] = useState<PublicDoor[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [verifyPhase, setVerifyPhase] = useState<KnockPhase | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // The session belongs to one wallet on one block. Any change of wallet state or height
  // clears it (adjusting state on a prop change, during render, as React recommends).
  const sessionKey = `${walletKeyOf(wallet)}|${height}`;
  const [seenKey, setSeenKey] = useState(sessionKey);
  const [seenHeight, setSeenHeight] = useState(height);
  if (seenKey !== sessionKey) {
    setSeenKey(sessionKey);
    setToken(null);
    setVerifyError(null);
    setVerifyPhase(null);
  }
  if (seenHeight !== height) {
    // Another block: drop its doors at once; the list effect reads the new block's.
    setSeenHeight(height);
    setList(null);
    setAdded([]);
    setDisabled(false);
  }
  // Each wallet state (and each block, and unmount) is a new generation: a verify
  // started in an earlier one is aborted and its answer dropped, even after an
  // A -> B -> A switch (the key string would match again, the generation does not).
  const generation = useRef(0);
  const verifyAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      generation.current += 1;
      verifyAbort.current?.abort();
    };
  }, [sessionKey]);

  useEffect(() => {
    if (!flagOn) return;
    let live = true;
    void listDoors(height).then((r) => {
      if (live) setList(r);
    });
    return () => {
      live = false;
    };
  }, [flagOn, height]);

  if (!flagOn || disabled || list === null || list.kind === 'disabled') return null;

  const isHolder = isHolderWallet(wallet, owner);
  const doors = list.kind === 'ok' ? [...list.doors, ...added.filter((a) => a.blockHeight === height && !list.doors.some((d) => d.id === a.id))] : [];
  if (!isHolder && doors.length === 0) return null;

  const sessionLost = (message: string) => {
    setToken(null);
    setVerifyError(`The check that you hold this block is no longer accepted: ${message} Check again to continue.`);
  };

  const verify = async () => {
    if (!wallet.walletAddress) return;
    const gen = generation.current;
    verifyAbort.current?.abort();
    const ctl = new AbortController();
    verifyAbort.current = ctl;
    setVerifyPhase('asking');
    setVerifyError(null);
    const r = await startBlockSession({
      height,
      walletAddress: wallet.walletAddress,
      signMessage: wallet.signMessage,
      signal: ctl.signal,
      onPhase: (p) => {
        if (generation.current === gen && !ctl.signal.aborted) setVerifyPhase(p);
      },
    });
    // A wallet or block change (or unmount) while this ran voids its answer.
    if (generation.current !== gen || ctl.signal.aborted || r.kind === 'aborted') return;
    setVerifyPhase(null);
    if (r.kind === 'ok') setToken(r.token);
    else setVerifyError(r.message);
  };

  const walletKey = walletKeyOf(wallet);

  return (
    <section className="mt-10" data-testid="block-doors" aria-labelledby="block-doors-title">
      <div className="mb-4">
        <h2 id="block-doors-title" className="text-[19px] font-semibold tracking-[-0.012em] text-text-1">
          Doors
        </h2>
        <p className="mt-1 max-w-[62ch] text-[14px] text-text-2" data-testid="doors-claim">
          {DOOR_CLAIM(height)}
        </p>
      </div>

      {list.kind === 'error' && (
        <p className="mb-4 rounded-[14px] border border-line-1 bg-surface-1 px-4 py-3 text-sm text-text-2" data-testid="doors-error">
          Doors could not be loaded: {list.message}
        </p>
      )}

      {isHolder && (
        <div className="mb-4 rounded-[20px] border border-line-1 bg-surface-1 p-5 md:p-6" data-testid="doors-owner">
          {token ? (
            <AddDoorForm
              height={height}
              token={token}
              onAdded={(d) => setAdded((prev) => [...prev, d])}
              onDisabled={() => setDisabled(true)}
              onUnauthorized={sessionLost}
            />
          ) : (
            <div>
              <p className="text-[14px] text-text-2">
                Adding a door and reading its visitor log need a fresh check, with one signature, that this wallet holds
                block {height}.
              </p>
              <button
                type="button"
                className={`${secondaryButton} mt-3 ${focusRing}`}
                onClick={verify}
                disabled={verifyPhase !== null}
                data-testid="doors-verify"
              >
                <KeyRound size={17} strokeWidth={1.75} aria-hidden="true" />
                {verifyPhase ? VERIFY_PHASE_LINE[verifyPhase] : 'Check that I hold this block · 1 signature'}
              </button>
              {verifyError && (
                <p className="mt-2 text-[14px] text-text-1" role="alert" data-testid="doors-verify-error">
                  {verifyError}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {doors.length > 0 ? (
        // Wrapping row: each card grows to fill its row, so one door spans the full width (doorqc N4) and a
        // last odd card is never left half-width; under 420 px of room each card takes a row of its own.
        <ul className="flex flex-wrap gap-[14px] md:gap-5" data-testid="doors-list">
          {doors.map((door) => (
            // Keyed by the wallet too: a wallet change remounts the card, so no open state or answer survives it.
            <li key={`${door.id}|${walletKey}|${height}`} className="min-w-0 flex-[1_1_420px]" data-testid="doors-list-item">
              <DoorCard
                height={height}
                door={door}
                token={token}
                knockingAvailable={list.kind === 'ok' ? list.knockingAvailable : true}
                onDisabled={() => setDisabled(true)}
                onUnauthorized={sessionLost}
              />
            </li>
          ))}
        </ul>
      ) : (
        list.kind === 'ok' && <p className="text-[14px] text-text-2">No doors on this block yet.</p>
      )}
    </section>
  );
}

/** False once the component has unmounted, so late answers are dropped. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

// ── Owner: add a door ─────────────────────────────────────────────────────

function AddDoorForm({
  height,
  token,
  onAdded,
  onDisabled,
  onUnauthorized,
}: {
  height: number;
  token: string;
  onAdded: (door: PublicDoor) => void;
  onDisabled: () => void;
  onUnauthorized: (message: string) => void;
}) {
  const [parcel, setParcel] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const parcelRef = useRef<HTMLInputElement>(null);
  const alive = useAlive();

  // The form appears right after the check succeeds, in place of the button that had focus.
  useEffect(() => {
    parcelRef.current?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(parcel);
    if (parcel.trim() === '' || !Number.isSafeInteger(n) || n < 0) {
      setMessage('The parcel is a whole number, 0 or more.');
      return;
    }
    setBusy(true);
    setMessage(null);
    const r = await createDoor({ height, token, parcelTxIndex: n, label: label.trim() || 'Door' });
    if (!alive.current) return;
    setBusy(false);
    if (r.kind === 'ok') {
      onAdded(r.door);
      setParcel('');
      setLabel('');
      setMessage(`Door added on parcel ${r.door.parcelTxIndex}.`);
    } else if (r.kind === 'disabled') {
      onDisabled();
    } else if (r.kind === 'unauthorized') {
      onUnauthorized(r.message);
    } else {
      setMessage(r.message);
    }
  };

  return (
    <form onSubmit={submit} data-testid="doors-add" noValidate>
      <h3 className="text-[15px] font-semibold text-text-1">Add a door</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-[140px_1fr]">
        <label className="grid gap-1 text-[13px] text-text-2">
          Parcel
          <input
            ref={parcelRef}
            className={field}
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={parcel}
            onChange={(e) => setParcel(e.target.value)}
            data-testid="doors-add-parcel"
          />
        </label>
        <label className="grid gap-1 text-[13px] text-text-2">
          Label
          <input
            className={field}
            type="text"
            maxLength={MAX_LABEL_LENGTH}
            placeholder="Front door"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            data-testid="doors-add-label"
          />
        </label>
      </div>
      <button type="submit" className={`${secondaryButton} mt-3 ${focusRing}`} disabled={busy} data-testid="doors-add-submit">
        {busy ? 'Adding…' : 'Add a door'}
      </button>
      {message && (
        <p className="mt-2 text-[14px] text-text-1" role="status" data-testid="doors-add-message">
          {message}
        </p>
      )}
    </form>
  );
}

// ── One door: state, knock, and (for the owner) its log ───────────────────

function DoorCard({
  height,
  door,
  token,
  knockingAvailable,
  onDisabled,
  onUnauthorized,
}: {
  height: number;
  door: PublicDoor;
  token: string | null;
  /** False while the server cannot sign visits (no attestation key): no Knock, a plain note instead. */
  knockingAvailable: boolean;
  onDisabled: () => void;
  onUnauthorized: (message: string) => void;
}) {
  const wallet = useGlobalWallet();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<KnockPhase | null>(null);
  const [result, setResult] = useState<KnockResult | null>(null);
  const [logVersion, setLogVersion] = useState(0);
  const alive = useAlive();
  const closed = door.enabled === false;
  // The card remounts on any wallet or block change; unmount aborts the knock in flight,
  // so it never prompts the wallet or posts to /open after the change.
  const knockAbort = useRef<AbortController | null>(null);
  useEffect(() => () => knockAbort.current?.abort(), []);

  const doKnock = async () => {
    if (!wallet.walletAddress) return;
    knockAbort.current?.abort();
    const ctl = new AbortController();
    knockAbort.current = ctl;
    setResult(null);
    setPhase('asking');
    const r = await knock({
      height,
      doorId: door.id,
      visitorAddress: wallet.walletAddress,
      signMessage: wallet.signMessage,
      signal: ctl.signal,
      onPhase: (p) => {
        if (alive.current && !ctl.signal.aborted) setPhase(p);
      },
    });
    if (!alive.current || ctl.signal.aborted || r.kind === 'aborted') return;
    setPhase(null);
    if (r.kind === 'disabled') {
      onDisabled();
      return;
    }
    setResult(r);
    // The door's state follows the server's answer only; an error leaves it as it was.
    if (r.kind === 'opened') setOpen(true);
    if (r.kind === 'refused') setOpen(false);
    if (r.kind === 'opened' || r.kind === 'refused') setLogVersion((v) => v + 1);
  };

  return (
    <article
      className="flex min-w-0 flex-col rounded-[20px] border border-line-1 bg-surface-1 p-5 md:p-6"
      data-testid="door-card"
      data-door-id={door.id}
      data-door-state={closed ? 'closed' : open ? 'open' : 'locked'}
    >
      <div className="flex items-start gap-4">
        <DoorVisual open={open && !closed} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 break-words text-[17px] font-semibold text-text-1">{door.label}</h3>
            {closed ? (
              <Chip tone="neutral" small chip="door" state="closed">
                Closed by the holder
              </Chip>
            ) : open ? (
              <Chip tone="ok" small chip="door" state="open" dot>
                Open for you
              </Chip>
            ) : (
              <Chip tone="neutral" small chip="door" state="locked">
                Locked
              </Chip>
            )}
          </div>
          <p className="mt-1 text-[14px] text-text-2">Parcel {door.parcelTxIndex}</p>
        </div>
      </div>

      {!closed && !knockingAvailable && (
        <p className="mt-4 text-[14px] text-text-2" data-testid="door-knocking-unavailable">
          {KNOCKING_UNAVAILABLE_LINE}
        </p>
      )}

      {!closed && knockingAvailable && (
        <div className="mt-4">
          {open && wallet.isConnected && wallet.walletAddress ? (
            // Open for this wallet: no second "Knock". Close only resets this page's view; the server keeps no open state.
            <>
              <button
                type="button"
                className={`${secondaryButton} ${focusRing}`}
                onClick={() => {
                  setOpen(false);
                  setResult(null);
                }}
                aria-label={`Close ${door.label}`}
                data-testid="door-close"
              >
                <DoorOpen size={17} strokeWidth={1.75} aria-hidden="true" />
                Close
              </button>
              <p className="mt-2 text-[13px] text-text-2" data-testid="door-close-note">
                Closing only changes this page. Nothing stays open on the server: every visit is checked on its own.
              </p>
            </>
          ) : wallet.isConnected && wallet.walletAddress ? (
            <button
              type="button"
              className={`${secondaryButton} ${focusRing}`}
              onClick={doKnock}
              disabled={phase !== null}
              aria-label={phase ? `${PHASE_LINE[phase]} ${door.label}` : `Knock on ${door.label}`}
              data-testid="door-knock"
            >
              <DoorClosed size={17} strokeWidth={1.75} aria-hidden="true" />
              {phase ? PHASE_LINE[phase] : 'Knock'}
            </button>
          ) : (
            <button type="button" className={linkButton} onClick={() => openWalletModal()} data-testid="door-connect">
              <Wallet size={16} strokeWidth={1.75} aria-hidden="true" />
              Connect a wallet to knock
            </button>
          )}
        </div>
      )}

      <div aria-live="polite">{result && <KnockAnswer result={result} doorLabel={door.label} />}</div>

      {token && (
        <DoorLog
          height={height}
          door={door}
          token={token}
          version={logVersion}
          onUnauthorized={onUnauthorized}
          onDisabled={onDisabled}
        />
      )}
    </article>
  );
}

/** A plain door in CSS: the panel swings back on open. No animation with reduced motion. */
function DoorVisual({ open }: { open: boolean }) {
  return (
    <div
      aria-hidden="true"
      data-testid="door-visual"
      className="relative h-[76px] w-[50px] shrink-0 rounded-t-[12px] border-2 border-bitcoin/70 bg-black/50 [perspective:420px]"
    >
      <div className={`absolute inset-[3px] rounded-t-[9px] bg-bitcoin-hi/25 ${open ? 'opacity-100' : 'opacity-0'}`} />
      <div
        className={`absolute inset-[3px] origin-left rounded-t-[9px] border border-bitcoin/50 bg-gradient-to-b from-bitcoin/30 to-bitcoin/10 transition-transform duration-700 ease-out motion-reduce:transition-none ${
          open ? '[transform:rotateY(-70deg)]' : ''
        }`}
      >
        <span className="absolute right-[6px] top-1/2 h-[6px] w-[6px] rounded-full bg-bitcoin" />
      </div>
    </div>
  );
}

function KnockAnswer({ result, doorLabel }: { result: KnockResult; doorLabel: string }) {
  if (result.kind === 'opened') {
    const r = result.receipt;
    return (
      <div className="mt-3" data-testid="door-answer" data-answer="opened">
        <p className="text-[15px] font-medium text-ok-text">{OPENED_LINE[result.authMethod] ?? 'Opened'}</p>
        <p className="mt-1 text-[13px] text-text-2">This visit was written to the door&apos;s log:</p>
        <LogRow
          doorLabel={doorLabel}
          entry={{
            occurredAt: r.occurredAt,
            visitorAddress: r.visitorAddress,
            decision: r.decision,
            seq: r.seq,
            knockMessage: result.knockMessage,
            visitorSignature: result.signature,
            entryHash: r.entryHash,
            prevHash: r.prevHash,
            serverSig: r.serverSig,
            serverKid: r.serverKid,
          }}
        />
      </div>
    );
  }
  if (result.kind === 'refused') {
    return (
      <div className="mt-3" data-testid="door-answer" data-answer="refused">
        <p className="text-[15px] font-medium text-text-1">{REFUSED_LINE}</p>
        {result.reason && <p className="mt-1 text-[13px] text-text-2">The server said: {result.reason}</p>}
        <p className="mt-1 text-[13px] text-text-2">{REFUSED_LOGGED}</p>
      </div>
    );
  }
  if (result.kind === 'error') {
    // Announced by the surrounding aria-live region; no role=alert inside it.
    return (
      <p className="mt-3 text-[14px] text-text-1" data-testid="door-answer" data-answer="error">
        {result.message}
      </p>
    );
  }
  return null;
}

type RowEntry = Pick<
  DoorVisitLogEntry,
  'occurredAt' | 'visitorAddress' | 'decision' | 'seq' | 'knockMessage' | 'visitorSignature' | 'entryHash' | 'prevHash'
> &
  Partial<Pick<DoorVisitLogEntry, 'serverSig' | 'serverKid'>>;

/** Where a stranger fetches the key that checks a row's server signature. */
export const DOOR_KEYS_PATH = '/.well-known/door-keys.json';

function LogRow({ entry, doorLabel }: { entry: RowEntry; doorLabel: string }) {
  const opened = entry.decision === 'allow';
  return (
    <div className="mt-2 rounded-xl border border-line-1 bg-black/20 p-3" data-testid="door-log-row" data-decision={opened ? 'opened' : 'refused'}>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[13.5px] text-text-1">
        <span className="font-mono text-text-2">#{entry.seq}</span>
        <span>{logTime(entry.occurredAt)}</span>
        <span className="font-mono">{shortAddress(entry.visitorAddress)}</span>
        <span className={opened ? 'text-ok-text' : 'text-text-1'}>{opened ? 'opened' : 'refused'}</span>
      </p>
      {entry.serverSig && entry.serverKid && (
        <p className="mt-1 text-[12.5px] text-text-2" data-testid="door-log-server-signed">
          Signed by the server (key {entry.serverKid})
        </p>
      )}
      <details className="mt-1">
        {/* display: list-item keeps the native disclosure triangle; py-3 + leading-5 = 44 px. */}
        <summary className={`cursor-pointer rounded-md py-3 text-[13.5px] leading-5 text-accent-cyan ${focusRing}`} data-testid="door-log-summary">
          Signature
          <span className="sr-only">
            {' '}
            of visit #{entry.seq} on {doorLabel}
          </span>
        </summary>
        <div className="mt-1 space-y-2 text-[12.5px] text-text-2">
          <p>Wallet address:</p>
          <div className="flex flex-wrap items-center gap-2">
            <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-text-1" data-testid="door-log-address">
              {entry.visitorAddress}
            </pre>
            <CopyButton text={entry.visitorAddress} label="address" iconOnly />
          </div>
          <p>Signed message:</p>
          <pre className="whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-text-1" data-testid="door-log-message">
            {entry.knockMessage}
          </pre>
          <p>Signature:</p>
          <pre className="whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-text-1" data-testid="door-log-signature">
            {entry.visitorSignature}
          </pre>
          <p>
            To check it yourself: paste the wallet address, the signed message and the signature into any BIP-322 message
            checker (Sparrow Wallet has one under Tools, Sign/Verify Message). It should say the signature is valid for that
            address.
          </p>
          <p className="break-all">
            Each entry also carries the fingerprint of the one before it ({String(entry.prevHash ?? '').slice(0, 18)}…), so an edited or
            removed entry breaks the chain. This entry: {String(entry.entryHash ?? '').slice(0, 18)}…
          </p>
          <p>Entry hash (what the server signs):</p>
          <div className="flex flex-wrap items-center gap-2">
            <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-text-1" data-testid="door-log-entry-hash">
              {String(entry.entryHash ?? '')}
            </pre>
            <CopyButton text={String(entry.entryHash ?? '')} label="entry hash" iconOnly />
          </div>
          {entry.serverSig && (
            <>
              <p>Server signature{entry.serverKid ? ` (key ${entry.serverKid})` : ''}:</p>
              <div className="flex flex-wrap items-center gap-2">
                <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all rounded-lg bg-black/30 p-2 font-mono text-text-1" data-testid="door-log-server-sig">
                  {entry.serverSig}
                </pre>
                <CopyButton text={entry.serverSig} label="server signature" iconOnly />
              </div>
            </>
          )}
          <p className="break-all" data-testid="door-log-keys-line">
            The server&apos;s public key that checks its signature on each entry is published at {DOOR_KEYS_PATH}: an
            Ed25519 signature over the entry hash text.
          </p>
        </div>
      </details>
    </div>
  );
}

function DoorLog({
  height,
  door,
  token,
  version,
  onUnauthorized,
  onDisabled,
}: {
  height: number;
  door: PublicDoor;
  token: string;
  version: number;
  onUnauthorized: (message: string) => void;
  onDisabled: () => void;
}) {
  const [log, setLog] = useState<LogResult | null>(null);
  const alive = useAlive();

  useEffect(() => {
    // Cancelled on unmount and when a new knock bumps `version`.
    const ctl = new AbortController();
    void fetchDoorLog({ height, doorId: door.id, token, signal: ctl.signal }).then((r) => {
      if (ctl.signal.aborted || !alive.current || r.kind === 'aborted') return;
      if (r.kind === 'unauthorized') onUnauthorized(r.message);
      else if (r.kind === 'disabled') onDisabled();
      else setLog(r);
    });
    return () => ctl.abort();
    // The callbacks are fresh closures each render; the read depends on the door, the token and the version only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, door.id, token, version]);

  return (
    <div className="mt-5 border-t border-line-1 pt-4" data-testid="door-log">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[14px] font-semibold text-text-1">Visitor log</h4>
      </div>
      {log === null && <p className="mt-2 text-[13.5px] text-text-2">Loading the log…</p>}
      {log?.kind === 'ok' && log.logs.length === 0 && <p className="mt-2 text-[13.5px] text-text-2">No visits yet.</p>}
      {log?.kind === 'ok' && log.logs.length > 0 && (
        <p className="mt-2" data-testid="door-log-chain" data-chain={log.chainValid ? 'ok' : 'broken'}>
          <Chip tone={log.chainValid ? 'ok' : 'warn'} small chip="door-log" state={log.chainValid ? 'chain-ok' : 'chain-broken'}>
            {chainLine(log.logs.length, log.wholeLog, log.chainValid)}
          </Chip>
        </p>
      )}
      {log?.kind === 'ok' && log.logs.map((entry) => <LogRow key={entry.id} entry={entry} doorLabel={door.label} />)}
      {log?.kind === 'error' && (
        <p className="mt-2 text-[13.5px] text-text-1" role="alert">
          The log could not be read: {log.message}
        </p>
      )}
    </div>
  );
}
