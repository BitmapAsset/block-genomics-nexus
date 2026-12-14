'use client';

import { useEffect, useState } from 'react';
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
  type DoorListResult,
  type KnockResult,
  type LogResult,
} from '@/lib/doors/client';
import type { DoorAuthMethod, DoorVisitLogEntry, PublicDoor } from '@/lib/doors/types';
import { MAX_LABEL_LENGTH } from '@/lib/doors/types';
import { isHolderWallet, type HolderOwner } from './holder-view';

/**
 * Doors on the block (PR 337's parcel doors, server-locked). Shown only with
 * the UI flag on (NEXT_PUBLIC_DOORS_UI=1 or `?doors=1`), only when the server
 * says doors are enabled, and only when the block has a door or the connected
 * wallet holds it. With the flag off it renders nothing and fetches nothing.
 *
 * Nothing here is optimistic: a door opens on screen only when the server says
 * it opened, and every message is the server's answer or that it could not be
 * reached. No `data-primary` here: the hero keeps the page's one main action.
 */

export const DOOR_CLAIM = (height: number) =>
  `Opens only for the wallet that holds block ${height} on Bitcoin, checked live. Every visit is signed and logged.`;

const OPENED_LINE: Record<Exclude<DoorAuthMethod, 'denied'>, string> = {
  owner: 'Opened: you hold this block',
  allowlist: "Opened: the holder put your wallet on this door's list",
  owner_pass: 'Opened: you have a guest pass from the holder',
};

export const REFUSED_LINE = 'Refused: this door opens only for the holder';

const linkButton =
  'inline-flex min-h-[44px] items-center gap-2 text-[14.5px] font-medium text-accent-cyan hover:underline focus-visible:outline-2 focus-visible:outline-accent-cyan';

const field =
  'min-h-[44px] w-full rounded-xl border border-line-2 bg-black/30 px-3 text-[15px] text-text-1 placeholder:text-text-3 focus-visible:outline-2 focus-visible:outline-accent-cyan';

export default function DoorsSection({ height, owner }: { height: number; owner: HolderOwner }) {
  const wallet = useGlobalWallet();
  // Read once in the browser; the server render and the first client render are both empty either way.
  const [flagOn] = useState(() => typeof window !== 'undefined' && doorsUiFlagOn(window.location.search));
  const [list, setList] = useState<DoorListResult | null>(null);
  const [added, setAdded] = useState<PublicDoor[]>([]);
  const [disabled, setDisabled] = useState(false);
  const [session, setSession] = useState<{ address: string; token: string } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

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
  const doors = list.kind === 'ok' ? [...list.doors, ...added.filter((a) => !list.doors.some((d) => d.id === a.id))] : [];
  if (!isHolder && doors.length === 0) return null;

  // A session belongs to the wallet that made it; another wallet sees none.
  const token = session && session.address === wallet.walletAddress ? session.token : null;
  const dropSession = () => setSession(null);

  const verify = async () => {
    if (!wallet.walletAddress) return;
    const address = wallet.walletAddress;
    setVerifying(true);
    setVerifyError(null);
    const r = await startBlockSession({ height, walletAddress: address, signMessage: wallet.signMessage });
    setVerifying(false);
    if (r.kind === 'ok') setSession({ address, token: r.token });
    else setVerifyError(r.message);
  };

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
              onUnauthorized={dropSession}
            />
          ) : (
            <div>
              <p className="text-[14px] text-text-2">
                Adding a door and reading its visitor log need a fresh check, with one signature, that this wallet holds
                block {height}.
              </p>
              <button
                type="button"
                className={`${secondaryButton} mt-3`}
                onClick={verify}
                disabled={verifying}
                data-testid="doors-verify"
              >
                <KeyRound size={17} strokeWidth={1.75} aria-hidden="true" />
                {verifying ? 'Waiting for your wallet…' : 'Check that I hold this block · 1 signature'}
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
        <ul className="grid gap-[14px] md:grid-cols-2 md:gap-5" data-testid="doors-list">
          {doors.map((door) => (
            <li key={door.id}>
              <DoorCard height={height} door={door} token={token} onDisabled={() => setDisabled(true)} onUnauthorized={dropSession} />
            </li>
          ))}
        </ul>
      ) : (
        list.kind === 'ok' && <p className="text-[14px] text-text-2">No doors on this block yet.</p>
      )}
    </section>
  );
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
  onUnauthorized: () => void;
}) {
  const [parcel, setParcel] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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
    setBusy(false);
    if (r.kind === 'ok') {
      onAdded(r.door);
      setParcel('');
      setLabel('');
      setMessage(`Door added on parcel ${r.door.parcelTxIndex}.`);
    } else if (r.kind === 'disabled') {
      onDisabled();
    } else {
      if (r.kind === 'unauthorized') onUnauthorized();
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
      <button type="submit" className={`${secondaryButton} mt-3`} disabled={busy} data-testid="doors-add-submit">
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
  onDisabled,
  onUnauthorized,
}: {
  height: number;
  door: PublicDoor;
  token: string | null;
  onDisabled: () => void;
  onUnauthorized: () => void;
}) {
  const wallet = useGlobalWallet();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<KnockResult | null>(null);
  const [logVersion, setLogVersion] = useState(0);

  const doKnock = async () => {
    if (!wallet.walletAddress) return;
    setBusy(true);
    const r = await knock({ height, doorId: door.id, visitorAddress: wallet.walletAddress, signMessage: wallet.signMessage });
    setBusy(false);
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
      data-door-state={open ? 'open' : 'locked'}
    >
      <div className="flex items-start gap-4">
        <DoorVisual open={open} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="min-w-0 break-words text-[17px] font-semibold text-text-1">{door.label}</h3>
            {open ? (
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

      <div className="mt-4">
        {wallet.isConnected && wallet.walletAddress ? (
          <button type="button" className={secondaryButton} onClick={doKnock} disabled={busy} data-testid="door-knock">
            {open ? <DoorOpen size={17} strokeWidth={1.75} aria-hidden="true" /> : <DoorClosed size={17} strokeWidth={1.75} aria-hidden="true" />}
            {busy ? 'Knocking… check your wallet' : 'Knock'}
          </button>
        ) : (
          <button type="button" className={linkButton} onClick={() => openWalletModal()} data-testid="door-connect">
            <Wallet size={16} strokeWidth={1.75} aria-hidden="true" />
            Connect a wallet to knock
          </button>
        )}
      </div>

      <div aria-live="polite">
        {result && <KnockAnswer result={result} />}
      </div>

      {token && <DoorLog height={height} doorId={door.id} token={token} version={logVersion} onUnauthorized={onUnauthorized} />}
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

function KnockAnswer({ result }: { result: KnockResult }) {
  if (result.kind === 'opened') {
    const r = result.receipt;
    return (
      <div className="mt-3" data-testid="door-answer" data-answer="opened">
        <p className="text-[15px] font-medium text-ok-text">{OPENED_LINE[result.authMethod as keyof typeof OPENED_LINE] ?? 'Opened'}</p>
        <p className="mt-1 text-[13px] text-text-2">This visit was written to the door&apos;s log:</p>
        <LogRow
          entry={{
            occurredAt: r.occurredAt,
            visitorAddress: r.visitorAddress,
            decision: r.decision,
            seq: r.seq,
            knockMessage: result.knockMessage,
            visitorSignature: result.signature,
            entryHash: r.entryHash,
            prevHash: r.prevHash,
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
        <p className="mt-1 text-[13px] text-text-2">The refusal was signed and logged too.</p>
      </div>
    );
  }
  if (result.kind === 'error') {
    return (
      <p className="mt-3 text-[14px] text-text-1" role="alert" data-testid="door-answer" data-answer="error">
        {result.message}
      </p>
    );
  }
  return null;
}

type RowEntry = Pick<
  DoorVisitLogEntry,
  'occurredAt' | 'visitorAddress' | 'decision' | 'seq' | 'knockMessage' | 'visitorSignature' | 'entryHash' | 'prevHash'
>;

function LogRow({ entry }: { entry: RowEntry }) {
  const opened = entry.decision === 'allow';
  return (
    <div className="mt-2 rounded-xl border border-line-1 bg-black/20 p-3" data-testid="door-log-row" data-decision={opened ? 'opened' : 'refused'}>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[13.5px] text-text-1">
        <span className="font-mono text-text-2">#{entry.seq}</span>
        <span>{logTime(entry.occurredAt)}</span>
        <span className="font-mono" title={entry.visitorAddress}>
          {shortAddress(entry.visitorAddress)}
        </span>
        <span className={opened ? 'text-ok-text' : 'text-text-1'}>{opened ? 'opened' : 'refused'}</span>
      </p>
      <details className="mt-1">
        <summary className="inline-flex min-h-[44px] cursor-pointer items-center text-[13.5px] text-accent-cyan">Signature</summary>
        <div className="mt-1 space-y-2 text-[12.5px] text-text-2">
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
            Each entry also carries the fingerprint of the one before it ({entry.prevHash.slice(0, 18)}…), so an edited or
            removed entry breaks the chain. This entry: {entry.entryHash.slice(0, 18)}…
          </p>
        </div>
      </details>
    </div>
  );
}

function DoorLog({
  height,
  doorId,
  token,
  version,
  onUnauthorized,
}: {
  height: number;
  doorId: string;
  token: string;
  version: number;
  onUnauthorized: () => void;
}) {
  const [log, setLog] = useState<LogResult | null>(null);

  useEffect(() => {
    let live = true;
    void fetchDoorLog({ height, doorId, token }).then((r) => {
      if (!live) return;
      if (r.kind === 'unauthorized') onUnauthorized();
      setLog(r);
    });
    return () => {
      live = false;
    };
    // onUnauthorized is a fresh closure each render; the fetch depends on the door, the token and the version only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, doorId, token, version]);

  return (
    <div className="mt-5 border-t border-line-1 pt-4" data-testid="door-log">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[14px] font-semibold text-text-1">Visitor log</h4>
        {log?.kind === 'ok' &&
          (log.chainValid ? (
            <Chip tone="ok" small chip="door-log" state="chain-ok">
              Chain checks out
            </Chip>
          ) : (
            <Chip tone="warn" small chip="door-log" state="chain-broken">
              Chain does not check out
            </Chip>
          ))}
      </div>
      {log === null && <p className="mt-2 text-[13.5px] text-text-2">Loading the log…</p>}
      {log?.kind === 'ok' && log.logs.length === 0 && <p className="mt-2 text-[13.5px] text-text-2">No visits yet.</p>}
      {log?.kind === 'ok' && [...log.logs].reverse().map((entry) => <LogRow key={entry.id} entry={entry} />)}
      {(log?.kind === 'error' || log?.kind === 'unauthorized') && (
        <p className="mt-2 text-[13.5px] text-text-1" role="alert">
          The log could not be read: {log.message}
        </p>
      )}
    </div>
  );
}
