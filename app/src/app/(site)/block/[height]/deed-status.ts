import { verifiedOnDeedRule, type BlockOwnership } from '@/lib/blockPageData';

/**
 * The deed chip's text and explanation, decided in one pure function so the
 * copy for every state can be tested without rendering the page.
 *
 * The chip follows the deed rule, like the ownership API: it turns green only
 * when the rule named the canonical deed, its two-host holder agreement is
 * under `DEED_FRESH_MS` (15 min) old with no check failure since, and that
 * holder equals the record. Past 15 minutes with no failure it drops to
 * neutral "Last verified <age>" (never falsely claiming "chain unreachable").
 * Only when a check has actually failed or sources disagree does it turn
 * amber, leading with "Last verified <age>" when a prior verified time exists,
 * or "Unverified · Bitcoin unreachable" when none does. "Checking" is only
 * ever said while a cold check is running without a prior quorum failure.
 */

/**
 * How long a successful two-host deed agreement stays green on the block page
 * when no check has failed since. Longer than `DISPLAY_TTL_MS` (5 min, the
 * render-cache re-warm interval) so an older successful check does not falsely
 * read as an outage; past this window with no failure the status drops to
 * neutral "Last verified <age>" instead of amber "chain unreachable".
 */
export const DEED_FRESH_MS = 15 * 60 * 1000;

export type DeedTone = 'verified' | 'neutral' | 'outage';

/** Which of the deed states the chip is in (PLAN-bg95 §7 + DESIGN-N2 Q6). */
export type DeedStateKey =
  | 'verified'
  | 'stale'
  | 'registry-behind'
  | 'disputed'
  | 'holder-disputed'
  | 'checking'
  | 'no-deed-found'
  | 'no-deed-on-file'
  | 'unreachable';

export interface DeedStatus {
  key: DeedStateKey;
  badge: string;
  tone: DeedTone;
  detail: string;
}

/** `2026-10-22 23:36 UTC`: rendered on the server, so one fixed zone for every reader. */
export function formatChainTime(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** `23:36 UTC`, the short form the chip uses. */
export function formatChainClock(iso: string): string {
  return `${iso.slice(11, 16)} UTC`;
}

/** "just now", "N min ago", "N h ago", "N days ago". */
export function ageOf(iso: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** A missing or unreadable check time is never fresh. */
function isFreshCheckTime(checkedAt: string | null | undefined, now: number): boolean {
  if (!checkedAt) return false;
  const ts = Date.parse(checkedAt);
  return Number.isFinite(ts) && now - ts < DEED_FRESH_MS;
}

/**
 * The latest holder check agreed: chain `ok` from at least two distinct
 * sources. A holder carried past a failed check (no sources) is not this.
 */
function twoSourcesAgreed(ownership: BlockOwnership): boolean {
  const a = ownership.availability;
  return a?.chain === 'ok' && new Set(a.sources ?? []).size >= 2;
}

export function hasQuorumFailure(ownership: BlockOwnership): boolean {
  const avail = ownership.availability;
  if (!avail) return false;
  if (avail.chain === 'unavailable') return true;
  if (avail.unavailableSince !== null && avail.unavailableSince !== undefined) return true;
  return avail.quorumReason !== undefined && avail.quorumReason !== null && avail.quorumReason !== 'agreed';
}

/**
 * True only when the last two-host agreement is under `DEED_FRESH_MS` (15 min)
 * old, matches the canonical deed and record, and no check has failed since
 * (`unavailableSince` is null and `quorumReason` is `agreed` or absent).
 * Keeps the page from ever looking greener than `/api/v1/ownership/verify`
 * for a failed check.
 */
export function isFreshAgreement(ownership: BlockOwnership, now: number): boolean {
  if (!verifiedOnDeedRule(ownership)) return false;
  if (ownership.deed?.unreachableSince) return false;
  if (hasQuorumFailure(ownership)) return false;
  if (!twoSourcesAgreed(ownership)) return false;
  // Only the time the page prints beside the holder counts (no fallback to `lastVerifiedAt`).
  const checkedAt = ownership.deed?.checkedAt ?? null;
  return isFreshCheckTime(checkedAt, now);
}

/**
 * Amber outage chip wording from DESIGN-N2 Q6 (used only when a check failed):
 *   - `one_source` + `lastVerifiedAt` → "Last verified <age> · 1 of 2 sources"
 *   - `no_source` + `lastVerifiedAt` → "Last verified <age> · chain unreachable"
 *   - no `lastVerifiedAt` → "Unverified · Bitcoin unreachable"
 */
export function outageBadge(ownership: BlockOwnership, now: number): string {
  const lastVerifiedAt =
    ownership.availability?.lastVerifiedAt ??
    (verifiedOnDeedRule(ownership) ? ownership.deed?.checkedAt ?? null : null);
  if (!lastVerifiedAt) return 'Unverified · Bitcoin unreachable';
  const age = ageOf(lastVerifiedAt, now);
  if (ownership.availability?.quorumReason === 'one_source') {
    return `Last verified ${age} · 1 of 2 sources`;
  }
  return `Last verified ${age} · chain unreachable`;
}

function staleStatus(rawCheckedAt: string | null | undefined, now: number): DeedStatus {
  const checkedAt = rawCheckedAt && Number.isFinite(Date.parse(rawCheckedAt)) ? rawCheckedAt : null;
  return {
    key: 'stale',
    badge: checkedAt ? `Last verified ${ageOf(checkedAt, now)}` : 'Last verified',
    tone: 'neutral',
    detail: checkedAt
      ? `Last verified on Bitcoin ${formatChainTime(checkedAt)}. Reload to check again.`
      : 'Last verified on Bitcoin. Reload to check again.',
  };
}

export function deedStatus(ownership: BlockOwnership, now: number = Date.now()): DeedStatus {
  const deed = ownership.deed;
  const quorumReason = ownership.availability?.quorumReason ?? null;

  if (isFreshAgreement(ownership, now)) {
    const checked = deed?.checkedAt ? ` · ${ageOf(deed.checkedAt, now)}` : '';
    const sources = ownership.availability?.sources;
    const detail =
      sources && sources.length >= 2
        ? `Confirmed by ${sources.length} sources. Whoever holds the deed controls everything standing on this block.`
        : 'Current holder of the deed inscription. Whoever holds the deed controls everything standing on this block.';
    return {
      key: 'verified',
      badge: `Verified on Bitcoin${checked}`,
      tone: 'verified',
      detail,
    };
  }

  if (verifiedOnDeedRule(ownership) && !deed?.unreachableSince && !hasQuorumFailure(ownership)) {
    return staleStatus(deed?.checkedAt ?? ownership.availability?.lastVerifiedAt ?? null, now);
  }

  if (
    deed?.verdict === 'canonical' &&
    ownership.onChainOwner !== null &&
    !ownership.inSync &&
    !deed.unreachableSince &&
    !hasQuorumFailure(ownership)
  ) {
    if (isFreshCheckTime(deed.checkedAt, now) && twoSourcesAgreed(ownership)) {
      return {
        key: 'registry-behind',
        badge: 'Holder on Bitcoin · record catching up',
        tone: 'neutral',
        detail: 'This is the holder Bitcoin reports for the deed. Block Genomics still lists an earlier holder and has not caught up yet.',
      };
    }
    return staleStatus(deed.checkedAt ?? ownership.availability?.lastVerifiedAt ?? null, now);
  }

  if (deed?.verdict === 'disputed') {
    return {
      key: 'disputed',
      badge: 'Deed disputed · under review',
      tone: 'outage',
      detail: 'Bitcoin sources do not agree on which inscription is the deed, so a person reviews it.',
    };
  }

  if (quorumReason === 'disputed') {
    return {
      key: 'holder-disputed',
      badge: 'Sources disagree · rechecking',
      tone: 'outage',
      detail: 'Bitcoin sources do not agree on the holder; a transfer may be confirming.',
    };
  }

  if (ownership.checkPending && !hasQuorumFailure(ownership)) {
    return {
      key: 'checking',
      badge: 'Checking…',
      tone: 'neutral',
      detail: deed?.queued
        ? 'Other blocks are being checked against Bitcoin first; this one follows.'
        : 'Checking the canonical deed on Bitcoin.',
    };
  }

  if (deed?.verdict === 'none') {
    return {
      key: 'no-deed-found',
      badge: 'No deed found on Bitcoin',
      tone: 'neutral',
      detail: 'Bitcoin shows no deed inscription for this block yet, so there is no holder to compare.',
    };
  }

  if (ownership.inscriptionId === null && deed?.verdict !== 'canonical') {
    // No id on file and no answer from the deed rule: the chain was never
    // asked about a holder, so "unreachable" would be a false reason.
    return {
      key: 'no-deed-on-file',
      badge: 'Not checked · no deed on file',
      tone: 'neutral',
      detail: 'Block Genomics has no deed inscription on file for this block, so Bitcoin was not checked.',
    };
  }

  const since = deed?.unreachableSince ?? ownership.availability?.unavailableSince ?? null;
  const lastVerifiedAt =
    ownership.availability?.lastVerifiedAt ??
    (verifiedOnDeedRule(ownership) ? deed?.checkedAt ?? null : null);
  const badge = outageBadge(ownership, now);

  if (quorumReason === 'one_source') {
    return {
      key: 'unreachable',
      badge,
      tone: 'outage',
      detail: lastVerifiedAt
        ? 'Only 1 Bitcoin source answered; writes paused.'
        : 'Only 1 Bitcoin source answered; record unconfirmed and writes paused.',
    };
  }

  const detail = lastVerifiedAt
    ? since
      ? `Bitcoin indexers unreachable since ${formatChainTime(since)}. Last verified ${formatChainTime(lastVerifiedAt)}.`
      : `Bitcoin could not be checked right now. Last verified ${formatChainTime(lastVerifiedAt)}.`
    : since
      ? `Bitcoin indexers unreachable since ${formatChainTime(since)}; record unconfirmed.`
      : 'Bitcoin could not be checked; record unconfirmed.';

  return {
    key: 'unreachable',
    badge,
    tone: 'outage',
    detail,
  };
}
