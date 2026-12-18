/**
 * The block panel's money rows. A parcel's VALUE is its output total; its fee
 * is a FEE (the coinbase's is SUBSIDY + FEES). The block's VALUE is the sum of
 * outputs, and subsidy + fees is its own row, counted once.
 *
 * Until this change the block VALUE summed every parcel's height input: the
 * coinbase's subsidy + all fees, plus every fee again (subsidy + 2 × fees), and
 * the parcel rows printed a fee as VALUE.
 */

import fs from 'fs';
import path from 'path';
import { blockMoney, formatBtc, parcelValueBtc, type ParcelMoney } from '@/lib/parcel-figures';

const SUBSIDY_SATS = 312_500_000; // 3.125 BTC
const FEES_SATS = [10_000, 20_000]; // non-coinbase fees
const FEE_TOTAL = FEES_SATS[0] + FEES_SATS[1];

/** Parcels the way generateParcels builds them from a fully fetched block. */
function fetchedBlock(): ParcelMoney[] {
  return [
    { isCoinbase: true, outSats: SUBSIDY_SATS + FEE_TOTAL, value: (SUBSIDY_SATS + FEE_TOTAL) / 1e8, valueKnown: true },
    { isCoinbase: false, outSats: 100_000_000, value: FEES_SATS[0] / 1e8, valueKnown: true },
    { isCoinbase: false, outSats: 50_000_000, value: FEES_SATS[1] / 1e8, valueKnown: true },
  ];
}

describe('blockMoney', () => {
  it('VALUE is the sum of every output; subsidy + fees is counted once', () => {
    const m = blockMoney(fetchedBlock());
    expect(m.valueBtc).toBeCloseTo((SUBSIDY_SATS + FEE_TOTAL + 100_000_000 + 50_000_000) / 1e8, 12);
    expect(m.subsidyPlusFeesBtc).toBeCloseTo((SUBSIDY_SATS + FEE_TOTAL) / 1e8, 12);
  });

  it('never yields subsidy + 2 × fees', () => {
    const doubled = (SUBSIDY_SATS + 2 * FEE_TOTAL) / 1e8;
    const m = blockMoney(fetchedBlock());
    expect(m.valueBtc).not.toBeCloseTo(doubled, 8);
    expect(m.subsidyPlusFeesBtc).not.toBeCloseTo(doubled, 8);
  });

  it('has no VALUE while any output total is unknown, and keeps the coinbase row', () => {
    const parcels = fetchedBlock();
    parcels[2] = { ...parcels[2], outSats: null };
    const m = blockMoney(parcels);
    expect(m.valueBtc).toBeNull();
    expect(m.subsidyPlusFeesBtc).toBeCloseTo((SUBSIDY_SATS + FEE_TOTAL) / 1e8, 12);
  });

  it('has no subsidy + fees row while the coinbase figure is a floor (partial fetch)', () => {
    const parcels = fetchedBlock();
    parcels[0] = { ...parcels[0], value: SUBSIDY_SATS / 1e8, valueKnown: false };
    expect(blockMoney(parcels).subsidyPlusFeesBtc).toBeNull();
  });

  it('reports nothing for an empty block', () => {
    expect(blockMoney([])).toEqual({ valueBtc: null, subsidyPlusFeesBtc: null });
  });
});

describe('parcelValueBtc', () => {
  it('is the output total, not the fee', () => {
    const [, tx] = fetchedBlock();
    expect(parcelValueBtc(tx)).toBe(1);
  });

  it('is zero for a zero-output transaction and unknown when not fetched', () => {
    expect(parcelValueBtc({ outSats: 0 })).toBe(0);
    expect(parcelValueBtc({ outSats: null })).toBeNull();
  });
});

describe('edge cases', () => {
  it('a zero-output transaction is a real zero, printed as one', () => {
    const parcels = fetchedBlock();
    parcels[2] = { ...parcels[2], outSats: 0 };
    const m = blockMoney(parcels);
    expect(m.valueBtc).toBeCloseTo((SUBSIDY_SATS + FEE_TOTAL + 100_000_000) / 1e8, 12);
    expect(formatBtc(parcelValueBtc(parcels[2]), 6, 'not fetched yet')).toBe('₿ 0.000000');
    expect(formatBtc(blockMoney([{ ...parcels[2], isCoinbase: true }]).valueBtc, 4, 'not fetched yet')).toBe('₿ 0.0000');
  });

  it.each([NaN, -1, Infinity, -Infinity])('outSats %p is unknown, never a figure', (bad) => {
    expect(parcelValueBtc({ outSats: bad })).toBeNull();
    const parcels = fetchedBlock();
    parcels[1] = { ...parcels[1], outSats: bad };
    expect(blockMoney(parcels).valueBtc).toBeNull();
    expect(formatBtc(parcelValueBtc({ outSats: bad }), 6, 'not fetched yet')).toBe('not fetched yet');
  });

  it('a block with no coinbase has no subsidy + fees row, but a VALUE when every output is known', () => {
    const m = blockMoney(fetchedBlock().slice(1));
    expect(m.subsidyPlusFeesBtc).toBeNull();
    expect(m.valueBtc).toBeCloseTo(1.5, 12);
  });

  it('a coinbase with an unknown output total: no VALUE, the subsidy + fees row stays', () => {
    const parcels = fetchedBlock();
    parcels[0] = { ...parcels[0], outSats: null };
    const m = blockMoney(parcels);
    expect(m.valueBtc).toBeNull();
    expect(m.subsidyPlusFeesBtc).toBeCloseTo((SUBSIDY_SATS + FEE_TOTAL) / 1e8, 12);
  });

  it('formatBtc prints the places asked for', () => {
    expect(formatBtc(3.12530001, 4, '-')).toBe('₿ 3.1253');
    expect(formatBtc(null, 4, '— not fetched yet')).toBe('— not fetched yet');
  });
});

describe('ParcelView prints these rows (source guard)', () => {
  const SRC = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'components', 'nexus', 'ParcelView.tsx'),
    'utf8',
  );

  it('takes the block rows from blockMoney and never sums the height input', () => {
    expect(SRC).toContain('blockMoney(parcels)');
    expect(SRC).not.toMatch(/reduce\(\(s, p\) => s \+ p\.value/);
    expect(SRC).toContain('label="SUBSIDY + FEES"');
  });

  it('carries outSats to ParcelData and prints a parcel VALUE from it', () => {
    expect(SRC).toContain('outSats: raw.outSats,');
    expect(SRC).toContain('parcelValueBtc(displayParcel)');
    expect(SRC).toContain('parcelValueBtc(hoveredParcel)');
    expect(SRC).toContain("label={displayParcel.isCoinbase ? 'SUBSIDY + FEES' : 'FEE'}");
  });

  it('the hover labels the fee FEE (Subsidy + fees on the coinbase) and prints it only when known', () => {
    const line = SRC.split('\n').find((l) => l.includes("hoveredParcel.isCoinbase ? 'Subsidy + fees' : 'Fee'"));
    expect(line).toBeDefined();
    expect(line).toMatch(/hoveredParcel\.valueKnown \? `₿ \$\{hoveredParcel\.value\.toFixed\(4\)\}` : 'not fetched yet'/);
    expect(SRC).toContain("formatBtc(parcelValueBtc(hoveredParcel), 4, 'not fetched yet')");
  });

  it('keeps building heights on the same input (owner: heights unchanged)', () => {
    expect(SRC).toContain('const buildHeight = Math.min(1, raw.value / Math.max(maxValue * 0.3, 0.001));');
    expect(SRC).toContain('const maxValue = Math.max(...rawParcels.map(p => p.value));');
  });
});
