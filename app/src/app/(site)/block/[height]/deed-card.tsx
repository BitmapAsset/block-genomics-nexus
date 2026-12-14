import { ArrowUpRight, CloudOff, ShieldCheck } from 'lucide-react';
import { ownerDisplay, shortenAddress, type BlockPageData } from '@/lib/blockPageData';
import { formatBytes } from '@/lib/genome-utils';
import Card from '@/components/ui/card';
import Chip from '@/components/ui/chip';
import Callout from '@/components/ui/callout';
import CopyButton from './copy-button';
import { formatChainClock, isFreshAgreement, type DeedStatus } from './deed-status';
import { parcelsText } from './hero-chips';
import { holderDeedLine } from './holder-view';

/**
 * The Deed card: who holds the deed, how sure the page is, and the inscription.
 *
 * Three states kept distinct on purpose: verified against the chain, on record
 * but not verifiable right now, and not registered on Block Genomics. The last
 * one says nothing about who holds the `.bitmap` on Bitcoin: this registry is
 * not the chain. During an outage, `registeredOwner` is never shown as "Held by"
 * and appears only as "Last recorded" when it equals the last two-host on-chain
 * answer; otherwise the card shows "Holder unavailable · Bitcoin unreachable".
 *
 * `holder` (bg98a2) is the connected holder's variant of a claimed block:
 * "Your deed", "Your address", the holder status line of `holderDeedLine`
 * where it has one, and where transfers are prepared. The chip, the caption
 * above the address and the inscription link keep the visitor rules.
 */

/** "Oct 31", UTC: rendered on the server, one zone for every reader. */
function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line-1 py-2.5 first:border-t-0">
      <dt className="text-[14px] text-text-2">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1 text-right text-[14px] text-text-1 tabular-nums">{children}</dd>
    </div>
  );
}

const icon = <ShieldCheck size={15} strokeWidth={1.75} aria-hidden="true" />;
const linkCls = 'inline-flex min-h-[44px] items-center gap-1 text-[14px] text-accent-cyan hover:underline';

export default function DeedCard({
  data,
  status,
  holder = false,
  now = Date.now(),
  proofLink = false,
}: {
  data: BlockPageData;
  status: DeedStatus | null;
  /** The connected holder's variant (claimed blocks only). */
  holder?: boolean;
  /** The page's clock, for the age on the holder line. */
  now?: number;
  /** Show the "Check it yourself" link to /block/<height>/proof (off by default; see showProofLink). */
  proofLink?: boolean;
}) {
  const { ownership, height } = data;

  if (!status) {
    return (
      <Card caption="Deed" icon={icon} testId="deed-card">
        <p className="mt-3 font-mono text-[16px] text-text-1">{height}.bitmap</p>
        <p className="mt-3 text-[15px] font-semibold text-text-1">{data.degraded ? 'Ownership unavailable' : 'Not yet on Block Genomics'}</p>
        <p className="mt-1 text-[14px] leading-[1.55] text-text-2">
          {data.degraded
            ? 'The ownership record could not be reached. This does not mean the block is unowned.'
            : `Nobody has verified ${height}.bitmap on Block Genomics yet. That says nothing about who holds it on Bitcoin.`}
        </p>
      </Card>
    );
  }

  const shownOwner = ownerDisplay(ownership);
  const outage = status.key === 'unreachable';
  const holderDisputed = status.key === 'holder-disputed';
  const holderLine = holder ? holderDeedLine(ownership, status, now) : null;
  const since = ownership.deed?.unreachableSince ?? ownership.availability?.unavailableSince ?? null;
  const lastVerifiedAt =
    ownership.availability?.lastVerifiedAt ??
    (ownership.inSync && ownership.deed?.verdict === 'canonical' ? ownership.deed?.checkedAt ?? null : null);
  const verifiedGreen = status.key === 'verified' && isFreshAgreement(ownership, now);

  // Only show a live on-chain address as "Held by"; during outages or stale
  // checks, only show `registeredOwner` as "Last recorded" when it equals the
  // last two-host on-chain answer (`lastVerifiedOwner`).
  const isLiveHolder =
    shownOwner.kind === 'holder' && (verifiedGreen || status.key === 'registry-behind');
  const lastRecorded = isLiveHolder
    ? null
    : shownOwner.kind === 'last-recorded'
      ? shownOwner.address
      : shownOwner.kind === 'holder' &&
          ownership.deed?.verdict === 'canonical' &&
          ownership.registeredOwner === shownOwner.address
        ? shownOwner.address
        : null;

  const chip = verifiedGreen ? (
    <Chip tone="ok" chip="deed" state={status.key} small>
      Verified
    </Chip>
  ) : status.key === 'stale' ? (
    <Chip tone="neutral" chip="deed" state={status.key} small>
      {status.badge}
    </Chip>
  ) : status.key === 'registry-behind' ? (
    <Chip tone="warn" chip="deed" state={status.key} small>
      Record syncing
    </Chip>
  ) : holderDisputed ? (
    <Chip tone="warn" chip="deed" state={status.key} small>
      Sources disagree
    </Chip>
  ) : status.key === 'disputed' ? (
    <Chip tone="warn" chip="deed" state={status.key} small>
      Disputed
    </Chip>
  ) : outage ? (
    <Chip tone="warn" chip="deed" state={status.key} small>
      {lastVerifiedAt ? 'Unreachable' : 'Unverified'}
    </Chip>
  ) : null;

  const canonicalId = ownership.deed?.canonicalId ?? null;
  const storedId = ownership.inscriptionId;
  const inscription = canonicalId
    ? { id: canonicalId, label: 'First valid inscription' }
    : storedId
      ? { id: storedId, label: 'Inscription on record' }
      : null;

  const unavailableText =
    status.key === 'checking'
      ? 'Checking Bitcoin…'
      : status.key === 'no-deed-found' || status.key === 'no-deed-on-file'
        ? 'No holder confirmed'
        : holderDisputed || status.key === 'disputed'
          ? 'Holder unavailable · sources disagree'
          : status.key === 'stale'
            ? 'Holder check out of date'
            : 'Holder unavailable · Bitcoin unreachable';

  const outageLine =
    ownership.availability?.quorumReason === 'one_source'
      ? status.badge
      : since
        ? `Bitcoin indexer unreachable since ${formatChainClock(since)}`
        : 'Bitcoin indexer unreachable';

  return (
    <Card caption={holder ? 'Your deed' : 'Deed'} icon={icon} chip={chip} testId="deed-card">
      <p tabIndex={-1} data-swap-focus className="mt-3 font-mono text-[16px] text-text-1">
        {height}.bitmap
      </p>
      {isLiveHolder ? (
        <p className="mt-2 text-[12.5px] font-medium uppercase tracking-[0.12em] text-text-3">
          Holder on Bitcoin
        </p>
      ) : lastRecorded ? (
        <p className="mt-2 text-[12.5px] font-medium uppercase tracking-[0.12em] text-text-3">
          Last verified holder
        </p>
      ) : null}

      <dl className="mt-1">
        {isLiveHolder && shownOwner.kind === 'holder' ? (
          <Row label={holder ? 'Your address' : 'Held by'}>
            <span className="truncate font-mono" title={shownOwner.address} data-testid="deed-holder">
              {shortenAddress(shownOwner.address)}
            </span>
            <CopyButton
              text={shownOwner.address}
              label="address"
              iconOnly
              className="-my-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-2 hover:bg-surface-3 hover:text-text-1"
            />
          </Row>
        ) : lastRecorded ? (
          <Row label="Last recorded">
            <span className="truncate font-mono" title={lastRecorded} data-testid="deed-holder">
              {shortenAddress(lastRecorded)}
            </span>
            <CopyButton
              text={lastRecorded}
              label="address"
              iconOnly
              className="-my-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-2 hover:bg-surface-3 hover:text-text-1"
            />
          </Row>
        ) : (
          <Row label="Holder">
            <span className="text-text-2" data-testid="deed-holder-unavailable">
              {unavailableText}
            </span>
          </Row>
        )}
        {data.chain && <Row label="Size">{formatBytes(data.chain.size)}</Row>}
        {data.chain && <Row label="Parcels">{parcelsText(data.chain.txCount)}</Row>}
      </dl>

      {outage ? (
        <>
          <p className="mt-3 text-[14px] text-text-2" data-testid="deed-status-line">{holderLine ?? outageLine}</p>
          <Callout
            tone="warn"
            icon={<CloudOff size={16} strokeWidth={1.75} aria-hidden="true" />}
            title="We can't check the deed on Bitcoin right now."
            testId="deed-outage"
            className="mt-3"
          >
            {lastVerifiedAt ? `Last check ${shortDate(lastVerifiedAt)}. ` : ''}
            {lastRecorded
              ? 'This is the last holder Bitcoin sources confirmed; it says nothing about a change of hands. Reload later to check again.'
              : ownership.availability?.quorumReason === 'one_source'
                ? 'Only 1 Bitcoin source answered; writes are paused. Reload later to check again.'
                : 'The holder cannot be confirmed right now. Reload later to check again.'}
          </Callout>
        </>
      ) : holderDisputed ? (
        <Callout
          tone="warn"
          icon={<CloudOff size={16} strokeWidth={1.75} aria-hidden="true" />}
          title="Bitcoin sources do not agree on the holder."
          testId="deed-disputed-holder"
          className="mt-3"
        >
          A transfer may be confirming. Rechecking.
        </Callout>
      ) : (
        <p className="mt-3 text-[14px] leading-[1.55] text-text-2" data-testid="deed-status-line">{holderLine ?? status.detail}</p>
      )}

      {holder && (
        <p className="mt-3 text-[14px] leading-[1.55] text-text-2" data-testid="deed-holder-transfers">
          Transfers and listings are Bitcoin transactions. You prepare them in the world view, apart from your guardian.
        </p>
      )}

      {inscription && (
        <div className="mt-auto pt-3">
          <a
            href={`https://ordinals.com/inscription/${inscription.id}`}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={linkCls}
            data-testid="deed-inscription"
          >
            {inscription.label}
            <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
            {outage && <span className="text-text-3">(may be out of date)</span>}
          </a>
        </div>
      )}

      {proofLink && (
        <div className={inscription ? '' : 'mt-auto pt-3'}>
          <a href={`/block/${height}/proof`} className={linkCls} data-testid="deed-proof-link">
            Check it yourself
            <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
          </a>
        </div>
      )}
    </Card>
  );
}
