'use client';

import { ArrowUpRight } from 'lucide-react';
import CopyButton from '../copy-button';
import type { ProofCheck } from './proof-rows';

const copyCls =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-2 hover:bg-surface-3 hover:text-text-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-cyan';
const linkCls =
  'inline-flex min-h-[44px] max-w-full items-center gap-1 [overflow-wrap:anywhere] text-[14px] text-accent-cyan hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-cyan';

/**
 * The "Check it yourself" disclosure for one row: each command with a copy
 * button and the output it gave, then links. A native <details>, so it works
 * before hydration, with the keyboard, and without motion.
 */
export default function CheckIt({ checks, note }: { checks: ProofCheck[]; note?: string }) {
  if (checks.length === 0) return null;
  return (
    <details className="group mt-3 min-w-0 rounded-[12px] border border-line-1 bg-surface-1" data-testid="check-it">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center px-4 text-[14px] font-medium text-accent-cyan focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-cyan">
        Check it yourself
      </summary>
      <div className="space-y-3 px-4 pb-4">
        {checks.map((c) =>
          c.kind === 'command' ? (
            <div key={c.command} data-testid="check-command">
              <div className="flex items-start gap-1">
                <code className="min-w-0 flex-1 break-all rounded-[8px] bg-bg-primary px-3 py-2 font-mono text-[12.5px] leading-[1.5] text-text-1" data-command={c.command}>
                  {c.command}
                </code>
                <CopyButton text={c.command} label="command" iconOnly className={copyCls} />
              </div>
              <p className="mt-1 break-all font-mono text-[12px] text-text-2" data-testid="check-expect">
                <span className="font-sans text-text-3">You should see: </span>
                {c.expect}
              </p>
            </div>
          ) : (
            <a
              key={c.href}
              href={c.href}
              className={linkCls}
              data-testid="check-link"
              {...(c.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
            >
              {c.text}
              <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </a>
          ),
        )}
        {/* Notes carry ids (a 64-hex txid and its output), so they must wrap anywhere on a 360 px screen. */}
        {note && (
          <p className="text-[13px] leading-[1.55] text-text-2 [overflow-wrap:anywhere]" data-testid="check-note">
            {note}
          </p>
        )}
      </div>
    </details>
  );
}
