/**
 * The money figures the 3D block panel prints, kept apart from what draws the
 * buildings.
 *
 * A parcel's VALUE is its transaction's output total (the figure that sizes
 * its square). Its FEE is what it paid the miner. The coinbase pays out the
 * block's subsidy plus every fee, so its own row is SUBSIDY + FEES. The block's
 * VALUE is the sum of every output, printed only when every output is known;
 * subsidy plus fees is the coinbase's figure, counted once. Summing the
 * coinbase's reward together with every fee again counts the fees twice.
 */

const SATS_PER_BTC = 100_000_000;

export interface ParcelMoney {
  isCoinbase: boolean;
  /** Output total in sats; null when it was not fetched. */
  outSats: number | null;
  /** Fee in BTC (coinbase: subsidy + every fee of the block). Drives building height. */
  value: number;
  /** Whether `value` is a fetched figure. */
  valueKnown: boolean;
}

/** A parcel's output value in BTC, or null when it is unknown. */
export function parcelValueBtc(p: Pick<ParcelMoney, 'outSats'>): number | null {
  const s = p.outSats;
  return typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s / SATS_PER_BTC : null;
}

/** A ₿ figure to `dp` places, or the not-fetched text when it is unknown (null). Zero is a figure. */
export function formatBtc(btc: number | null, dp: number, unknown: string): string {
  return btc === null ? unknown : `₿ ${btc.toFixed(dp)}`;
}

export interface BlockMoney {
  /** Σ outputs in BTC; null unless every parcel's output total is known. */
  valueBtc: number | null;
  /** Subsidy + every fee, once (the coinbase's figure); null when not known. */
  subsidyPlusFeesBtc: number | null;
}

export function blockMoney(parcels: readonly ParcelMoney[]): BlockMoney {
  let sats = 0;
  let allKnown = parcels.length > 0;
  for (const p of parcels) {
    const v = parcelValueBtc(p);
    if (v === null) { allKnown = false; break; }
    sats += p.outSats as number;
  }
  const coinbase = parcels.find(p => p.isCoinbase);
  return {
    valueBtc: allKnown ? sats / SATS_PER_BTC : null,
    subsidyPlusFeesBtc: coinbase && coinbase.valueKnown ? coinbase.value : null,
  };
}
