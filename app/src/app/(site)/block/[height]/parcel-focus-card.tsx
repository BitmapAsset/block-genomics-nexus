'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, LayoutGrid, Navigation, X } from 'lucide-react';
import {
  COINBASE_INDEX,
  COINBASE_LABEL,
  isCoinbaseParcel,
  parcelMetres,
  parcelSizeCells,
  type ParcelGrid,
} from '@/lib/parcel-grid';

/** Number of parcel rows rendered per page in the parcel finder. */
export const FINDER_PAGE_SIZE = 50;

const EN_US_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const EN_US_DEC = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function formatEdgeM(edgeM: number): string {
  if (edgeM > 0 && edgeM < 1) return EN_US_DEC.format(edgeM);
  return EN_US_INT.format(Math.round(edgeM));
}

function formatAreaM2(areaM2: number): string {
  if (areaM2 > 0 && areaM2 < 10) return EN_US_DEC.format(areaM2);
  return EN_US_INT.format(Math.round(areaM2));
}

function formatMetricsLine(grid: ParcelGrid, index: number): string | null {
  const m = parcelMetres(grid, index);
  if (!m) return null;
  const edge = formatEdgeM(m.edgeM);
  return `${edge} m × ${edge} m · ${formatAreaM2(m.areaM2)} m²`;
}

function formatDimensionsShort(grid: ParcelGrid, index: number): string {
  const m = parcelMetres(grid, index);
  if (!m) return '';
  const edge = formatEdgeM(m.edgeM);
  return `${edge} m × ${edge} m`;
}

export interface ParcelsButtonProps {
  open: boolean;
  onToggle: () => void;
  onClearHover: () => void;
}

/**
 * 44 px trigger button overlaid at the bottom-right corner of the block art
 * (opposite the scale chip) once the parcel layout is ready. Stops pointer and
 * click propagation so toggling the finder never selects a parcel beneath it.
 */
export function ParcelsButton({ open, onToggle, onClearHover }: ParcelsButtonProps) {
  const stopPointer = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
  }, []);

  const handlePointerEnter = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onClearHover();
    },
    [onClearHover],
  );

  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onToggle();
    },
    [onToggle],
  );

  return (
    <button
      type="button"
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
      onPointerMove={handlePointerEnter}
      onPointerEnter={handlePointerEnter}
      onClick={handleClick}
      aria-expanded={open}
      aria-controls="parcel-finder"
      data-testid="parcel-finder-toggle"
      className={`absolute bottom-2 right-2 z-20 inline-flex min-h-[44px] min-w-[44px] items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium backdrop-blur-sm transition-colors duration-150 motion-reduce:transition-none ${
        open
          ? 'border-[#38E8FF]/60 bg-bg-primary/95 text-[#38E8FF]'
          : 'border-line-2 bg-bg-primary/90 text-text-1 hover:border-[#FFB84D]/60 hover:bg-bg-secondary'
      }`}
    >
      <LayoutGrid size={14} strokeWidth={1.75} aria-hidden="true" />
      Parcels
    </button>
  );
}

export interface ParcelFocusCardProps {
  grid: ParcelGrid;
  height: number;
  pinned: number | null;
  finderOpen: boolean;
  reducedMotion: boolean;
  inSlot?: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  worldLinkRef: RefObject<HTMLAnchorElement | null>;
  onSelect: (index: number) => void;
  onClose: () => void;
  onCloseFinder: () => void;
}

type FinderSort = 'order' | 'largest';

/**
 * In-flow parcel details card and simple parcel finder rendered in Hero's
 * `[data-parcel-panel-slot]` (or in place below the art outside Hero; never
 * `position: fixed`, keeping PhoneDock clear). Its secondary world link
 * intentionally omits `data-primary` and `?parcel=`.
 */
export default function ParcelFocusCard({
  grid,
  height,
  pinned,
  finderOpen,
  reducedMotion,
  inSlot = false,
  containerRef,
  worldLinkRef,
  onSelect,
  onClose,
  onCloseFinder,
}: ParcelFocusCardProps) {
  const [jumpInput, setJumpInput] = useState('');
  const [jumpError, setJumpError] = useState<string | null>(null);
  const [sort, setSort] = useState<FinderSort>('order');
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
    setJumpInput('');
    setJumpError(null);
    setSort('order');
  }, [grid]);

  const sortedBySize = useMemo(() => {
    if (sort !== 'largest') return null;
    const indices = Array.from({ length: grid.count }, (_, i) => i);
    indices.sort((a, b) => {
      const diff = parcelSizeCells(grid, b) - parcelSizeCells(grid, a);
      return diff !== 0 ? diff : a - b;
    });
    return indices;
  }, [grid, sort]);

  const totalPages = Math.max(1, Math.ceil(grid.count / FINDER_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);

  const visibleIndices = useMemo(() => {
    if (!finderOpen) return [];
    const start = safePage * FINDER_PAGE_SIZE;
    const end = Math.min(grid.count, start + FINDER_PAGE_SIZE);
    const out: number[] = [];
    for (let i = start; i < end; i++) {
      out.push(sortedBySize ? sortedBySize[i] : i);
    }
    return out;
  }, [finderOpen, grid.count, safePage, sortedBySize]);

  const handlePrev = useCallback(() => {
    if (pinned !== null && pinned > 0) onSelect(pinned - 1);
  }, [onSelect, pinned]);

  const handleNext = useCallback(() => {
    if (pinned !== null && pinned < grid.count - 1) onSelect(pinned + 1);
  }, [grid.count, onSelect, pinned]);

  const handleJumpChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    setJumpInput(e.target.value);
    setJumpError(null);
  }, []);

  const handleJumpSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const trimmed = jumpInput.trim();
      if (!/^\d+$/.test(trimmed)) {
        setJumpError(`Enter a parcel index from 0 to ${EN_US_INT.format(grid.count - 1)}.`);
        return;
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed >= grid.count) {
        setJumpError(`Enter a parcel index from 0 to ${EN_US_INT.format(grid.count - 1)}.`);
        return;
      }
      setJumpError(null);
      setJumpInput('');
      onSelect(parsed);
      onCloseFinder();
    },
    [grid.count, jumpInput, onCloseFinder, onSelect],
  );

  const handleJumpCoinbase = useCallback(() => {
    setJumpError(null);
    onSelect(COINBASE_INDEX);
    onCloseFinder();
  }, [onCloseFinder, onSelect]);

  const handleSortOrder = useCallback(() => {
    setSort('order');
    setPage(0);
  }, []);

  const handleSortLargest = useCallback(() => {
    setSort('largest');
    setPage(0);
  }, []);

  const handleRowClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const raw = e.currentTarget.dataset.parcelIndex;
      if (raw === undefined) return;
      const idx = Number.parseInt(raw, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < grid.count) {
        onSelect(idx);
        onCloseFinder();
      }
    },
    [grid.count, onCloseFinder, onSelect],
  );

  const handlePrevPage = useCallback(() => {
    setPage((p) => Math.max(0, p - 1));
  }, []);

  const handleNextPage = useCallback(() => {
    setPage((p) => Math.min(totalPages - 1, p + 1));
  }, [totalPages]);

  if (pinned === null && !finderOpen) return null;

  const metricsLine = pinned !== null ? formatMetricsLine(grid, pinned) : null;
  const contextLine = `one of ${EN_US_INT.format(grid.count)} in district ${EN_US_INT.format(height)}`;
  const cardMotion = reducedMotion ? '' : 'transition-opacity duration-150';

  return (
    <div
      ref={containerRef}
      className={`${inSlot ? '' : 'mt-3 '}space-y-3 px-4 md:px-0`}
      style={{
        scrollMarginTop: '80px',
        scrollMarginBottom: 'calc(152px + env(safe-area-inset-bottom))',
      }}
      data-testid="parcel-panel"
    >
      {pinned !== null && (
        <section
          aria-label={`Parcel #${pinned}`}
          data-testid="parcel-focus-card"
          className={`rounded-[20px] border border-line-2 bg-bg-secondary/95 p-3.5 md:p-5 ${cardMotion}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  className="text-[18px] font-semibold leading-tight tracking-[-0.015em] text-text-1 tabular-nums"
                  data-testid="parcel-focus-title"
                >
                  {`Parcel #${pinned}`}
                </h3>
                {isCoinbaseParcel(pinned) && (
                  <span
                    className="inline-flex min-h-[24px] items-center rounded-full border border-bitcoin/45 bg-bitcoin/15 px-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FFB84D]"
                    data-testid="parcel-coinbase-badge"
                  >
                    {COINBASE_LABEL}
                  </span>
                )}
              </div>
              <p
                className="mt-0.5 text-[13px] text-text-2 tabular-nums"
                data-testid="parcel-focus-position"
              >
                {contextLine}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close parcel details"
              data-testid="parcel-close"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line-1 text-text-2 transition-colors duration-150 hover:bg-surface-3 hover:text-text-1 motion-reduce:transition-none"
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          {metricsLine && (
            <p
              className="mt-2 font-mono text-[13.5px] text-[#38E8FF] tabular-nums md:mt-2.5 md:text-[14px]"
              data-testid="parcel-focus-metres"
            >
              {metricsLine}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 md:mt-4 md:gap-2">
            <div className="flex items-center gap-1.5 md:gap-2">
              <button
                type="button"
                onClick={handlePrev}
                disabled={pinned <= 0}
                data-testid="parcel-prev"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-0.5 rounded-full border border-line-2 bg-surface-2 px-2.5 text-[13px] font-medium text-text-1 transition-colors duration-150 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none md:gap-1 md:px-3.5 md:text-[13.5px]"
              >
                <ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />
                Prev
              </button>
              <button
                type="button"
                onClick={handleNext}
                disabled={pinned >= grid.count - 1}
                data-testid="parcel-next"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-0.5 rounded-full border border-line-2 bg-surface-2 px-2.5 text-[13px] font-medium text-text-1 transition-colors duration-150 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none md:gap-1 md:px-3.5 md:text-[13.5px]"
              >
                Next
                <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>

            <Link
              ref={worldLinkRef}
              href={`/world/${height}`}
              className="inline-flex min-h-[44px] items-center justify-center gap-1 whitespace-nowrap rounded-full border border-line-2 bg-surface-3 px-2.5 text-[12.5px] font-medium text-text-1 transition-colors duration-150 hover:bg-white/[0.12] motion-reduce:transition-none md:min-h-[48px] md:gap-2 md:px-5 md:text-[15px]"
              data-testid="parcel-world-link"
            >
              <Navigation size={14} strokeWidth={1.75} aria-hidden="true" />
              Enter the block in 3D
            </Link>
          </div>
        </section>
      )}

      {finderOpen && (
        <section
          id="parcel-finder"
          aria-label="Parcel finder"
          data-testid="parcel-finder"
          className={`rounded-[20px] border border-line-2 bg-bg-secondary/95 p-4 md:p-5 ${cardMotion}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h3 className="text-[15px] font-semibold text-text-1">Parcels</h3>
              <span className="text-[12.5px] text-text-3 tabular-nums">
                {`${EN_US_INT.format(grid.count)} total`}
              </span>
            </div>
            <button
              type="button"
              onClick={onCloseFinder}
              aria-label="Close parcel finder"
              data-testid="parcel-finder-close"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line-1 text-text-2 transition-colors duration-150 hover:bg-surface-3 hover:text-text-1 motion-reduce:transition-none"
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <form onSubmit={handleJumpSubmit} className="mt-3 flex items-center gap-2">
            <label htmlFor="parcel-jump-input" className="sr-only">
              Jump to parcel index
            </label>
            <input
              id="parcel-jump-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={Math.max(0, grid.count - 1)}
              value={jumpInput}
              onChange={handleJumpChange}
              placeholder={`Jump to index (0–${Math.max(0, grid.count - 1)})`}
              data-testid="parcel-jump-input"
              className="min-h-[44px] min-w-0 flex-1 rounded-[12px] border border-line-2 bg-bg-primary px-3 text-[14px] text-text-1 tabular-nums placeholder:text-text-3 focus:border-[#38E8FF] focus:outline-none"
            />
            <button
              type="submit"
              data-testid="parcel-jump-submit"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[12px] border border-line-2 bg-surface-3 px-4 text-[14px] font-medium text-text-1 transition-colors duration-150 hover:bg-white/[0.12] motion-reduce:transition-none"
            >
              Go
            </button>
          </form>

          {jumpError && (
            <p role="alert" className="mt-2 text-[12.5px] text-warn-text">
              {jumpError}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleJumpCoinbase}
              data-testid="parcel-finder-coinbase"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-bitcoin/40 bg-bitcoin/10 px-3.5 text-[13px] font-medium text-[#FFB84D] transition-colors duration-150 hover:bg-bitcoin/20 motion-reduce:transition-none"
            >
              {`${COINBASE_LABEL} #0`}
            </button>
            <div className="flex items-center gap-1.5" role="group" aria-label="Sort parcels">
              <button
                type="button"
                onClick={handleSortOrder}
                aria-pressed={sort === 'order'}
                className={`inline-flex min-h-[44px] items-center rounded-full border px-3 text-[12.5px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  sort === 'order'
                    ? 'border-[#38E8FF]/50 bg-[#38E8FF]/10 text-[#38E8FF]'
                    : 'border-line-1 bg-surface-1 text-text-2 hover:text-text-1'
                }`}
              >
                Order
              </button>
              <button
                type="button"
                onClick={handleSortLargest}
                aria-pressed={sort === 'largest'}
                className={`inline-flex min-h-[44px] items-center rounded-full border px-3 text-[12.5px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  sort === 'largest'
                    ? 'border-[#38E8FF]/50 bg-[#38E8FF]/10 text-[#38E8FF]'
                    : 'border-line-1 bg-surface-1 text-text-2 hover:text-text-1'
                }`}
              >
                Largest
              </button>
            </div>
          </div>

          <ul
            className="mt-3 max-h-[264px] space-y-1 overflow-y-auto pr-1"
            data-testid="parcel-finder-list"
          >
            {visibleIndices.map((idx) => {
              const active = pinned === idx;
              return (
                <li key={idx}>
                  <button
                    type="button"
                    data-parcel-index={idx}
                    onClick={handleRowClick}
                    className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[10px] border px-3 text-left text-[13.5px] tabular-nums transition-colors duration-150 motion-reduce:transition-none ${
                      active
                        ? 'border-bitcoin/50 bg-bitcoin/10 text-text-1'
                        : 'border-transparent bg-surface-1 text-text-1 hover:border-line-2 hover:bg-surface-2'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-mono">
                      <span>{`#${idx}`}</span>
                      {isCoinbaseParcel(idx) && (
                        <span className="rounded-full border border-bitcoin/40 bg-bitcoin/15 px-2 py-0.5 font-sans text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#FFB84D]">
                          {COINBASE_LABEL}
                        </span>
                      )}
                    </span>
                    <span className="text-[12.5px] text-text-2">{formatDimensionsShort(grid, idx)}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {totalPages > 1 && (
            <div className="mt-3 flex items-center justify-between gap-2 border-t border-line-1 pt-3">
              <button
                type="button"
                onClick={handlePrevPage}
                disabled={safePage === 0}
                aria-label="Previous page"
                data-testid="parcel-finder-prev-page"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full border border-line-2 bg-surface-2 px-3 text-[13px] text-text-1 transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
              >
                <ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />
                Prev page
              </button>
              <span className="text-[12.5px] text-text-2 tabular-nums" data-testid="parcel-finder-page">
                {`Page ${EN_US_INT.format(safePage + 1)} of ${EN_US_INT.format(totalPages)}`}
              </span>
              <button
                type="button"
                onClick={handleNextPage}
                disabled={safePage >= totalPages - 1}
                aria-label="Next page"
                data-testid="parcel-finder-next-page"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full border border-line-2 bg-surface-2 px-3 text-[13px] text-text-1 transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
              >
                Next page
                <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
