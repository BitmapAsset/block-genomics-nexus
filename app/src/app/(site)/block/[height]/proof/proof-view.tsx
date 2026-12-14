import Link from 'next/link';
import type { BlockPageData } from '@/lib/blockPageData';
import type { BlockGuardianView } from '@/lib/blockGuardian';
import { primaryButton } from '@/components/ui/button';
import Chip from '@/components/ui/chip';
import type { DeedStatus } from '../deed-status';
import CheckIt from './check-it';
import { LABEL_MEANING, LABEL_TEXT, LIMITS, proofRows, type ProofLabel, type ProofRow } from './proof-rows';

/** The proof page body: pure render of the loader's data (server component, no fetch). */
const LABEL_ORDER: ProofLabel[] = ['on-bitcoin', 'computed', 'two-sources', 'site-record'];

function LabelChip({ row }: { row: ProofRow }) {
  // Green only for the holder row in the reducer's fresh-agreement states.
  const tone = row.tone === 'verified' ? 'ok' : row.tone === 'outage' ? 'warn' : 'neutral';
  return (
    <Chip tone={tone} chip="proof-label" state={row.label} small>
      {LABEL_TEXT[row.label]}
    </Chip>
  );
}

function Row({ row }: { row: ProofRow }) {
  return (
    <li className="min-w-0 rounded-[16px] border border-line-1 bg-surface-1 p-4 md:p-5" data-testid={`proof-row-${row.id}`} data-label={row.label} data-tone={row.tone}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-[16px] font-semibold text-text-1 [overflow-wrap:anywhere]" data-testid="proof-title">
          {row.title}
        </h2>
        <LabelChip row={row} />
      </div>
      {row.value !== null && (
        <p className="mt-2 break-all font-mono text-[14px] text-text-1" data-testid="proof-value">
          {row.value}
        </p>
      )}
      <p className="mt-2 text-[14px] leading-[1.55] text-text-2 [overflow-wrap:anywhere]" data-testid="proof-detail">
        {row.detail}
      </p>
      <CheckIt checks={row.checks} note={row.note} />
    </li>
  );
}

export default function ProofView({
  data,
  guardian,
  status,
}: {
  data: BlockPageData;
  guardian: BlockGuardianView;
  status: DeedStatus | null;
}) {
  const rows = proofRows(data, guardian, status);
  const { height } = data;
  return (
    <main className="bp-dark bg-bg-primary">
      <div className="mx-auto max-w-[760px] px-4 pb-[calc(96px+env(safe-area-inset-bottom))] pt-4 md:px-10 md:pb-16 md:pt-6">
        <h1 className="mt-2 text-[24px] font-semibold leading-tight text-text-1 [overflow-wrap:anywhere] md:text-[30px]">
          Check block {height} yourself
        </h1>
        <p className="mt-3 text-[15px] leading-[1.6] text-text-2 [overflow-wrap:anywhere]">
          Each line says what this site claims about {height}.bitmap, where the claim comes from, and how you can
          check it without trusting this site. Open “Check it yourself” on a line for a command you can paste into a
          terminal.
        </p>

        {data.degraded && (
          <p className="mt-4 rounded-[14px] border border-line-1 bg-surface-1 px-4 py-3 text-sm text-text-2 [overflow-wrap:anywhere]" data-testid="proof-degraded">
            This site&apos;s records could not be read just now, so only the Bitcoin lines are shown.
          </p>
        )}

        <dl className="mt-5 grid gap-2 sm:grid-cols-2" data-testid="proof-legend">
          {LABEL_ORDER.map((l) => (
            <div key={l} className="rounded-[12px] border border-line-1 px-3 py-2">
              <dt className="text-[13px] font-semibold text-text-1">{LABEL_TEXT[l]}</dt>
              <dd className="mt-0.5 text-[13px] leading-[1.5] text-text-2 [overflow-wrap:anywhere]">{LABEL_MEANING[l]}</dd>
            </div>
          ))}
        </dl>

        <ol className="mt-6 space-y-3" data-testid="proof-rows">
          {rows.map((r) => (
            <Row key={r.id} row={r} />
          ))}
        </ol>

        <section className="mt-8" data-testid="proof-limits">
          <h2 className="text-[16px] font-semibold text-text-1 [overflow-wrap:anywhere]">What this page cannot prove</h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] leading-[1.55] text-text-2 [overflow-wrap:anywhere]">
            {LIMITS.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>

        <div className="mt-8">
          <Link href={`/block/${height}`} className={primaryButton} data-primary="">
            Back to block {height}
          </Link>
        </div>
      </div>
    </main>
  );
}
