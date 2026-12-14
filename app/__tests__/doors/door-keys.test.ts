/**
 * The retired-keys parser behind /.well-known/door-keys.json (lib/doors/door-keys.ts), round 10:
 * a bad entry is skipped and never throws, the published key is the canonical base64 of the decoded bytes, the first
 * entry for a kid wins, an entry equal to the active key is left out, a date that is not a real calendar instant is
 * dropped, and one env value is parsed (and warned about) once. Keys come from made-up test seeds only.
 */

import * as core from '@/lib/block-event-core';
import { buildDoorKeysFile, parseRetiredDoorKeys } from '@/lib/doors/door-keys';
import { TEST_ATTESTATION_SEED_HEX, TEST_ATTESTATION_SEED_HEX_K0, TEST_ATTESTATION_SEED_HEX_K2 } from '../app/doors-ui-fixtures';

function pub(seedHex: string) {
  const k = core.parseSystemKey(seedHex)!;
  return { kid: k.kid, publicKey: Buffer.from(k.publicKey).toString('base64'), raw: k.publicKey };
}

const AT = '2026-12-14T12:00:00.000Z';
let n = 0;
/** A distinct env text each call (the parser caches by the raw value). */
const env = (list: unknown[]) => JSON.stringify(list) + ' '.repeat(++n);

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('R10-2 retired door keys', () => {
  it('R10-2a publishes the canonical base64 of the decoded bytes, not the env text', () => {
    const k0 = pub(TEST_ATTESTATION_SEED_HEX_K0);
    const sloppy = ` ${k0.publicKey.replace(/=+$/, '')}\n`;
    expect(sloppy).not.toBe(k0.publicKey);
    expect(parseRetiredDoorKeys(env([{ kid: k0.kid, publicKey: sloppy, retiredAt: AT }]))).toEqual([
      { kid: k0.kid, publicKey: k0.publicKey, retiredAt: AT },
    ]);
  });

  it('R10-2b a decoder that throws skips the entry; the others are still published', () => {
    const k0 = pub(TEST_ATTESTATION_SEED_HEX_K0);
    const k2 = pub(TEST_ATTESTATION_SEED_HEX_K2);
    const real = core.fromBase64;
    jest.spyOn(core, 'fromBase64').mockImplementation((s: string) => {
      if (s === k0.publicKey) throw new Error('decoder blew up');
      return real(s);
    });
    const raw = env([
      { kid: k0.kid, publicKey: k0.publicKey, retiredAt: AT },
      { kid: k2.kid, publicKey: k2.publicKey, retiredAt: AT },
    ]);
    expect(() => parseRetiredDoorKeys(raw)).not.toThrow();
    expect(parseRetiredDoorKeys(raw).map((r) => r.kid)).toEqual([k2.kid]);
  });

  it('R10-2c the first entry for a kid wins', () => {
    const k0 = pub(TEST_ATTESTATION_SEED_HEX_K0);
    const out = parseRetiredDoorKeys(
      env([
        { kid: k0.kid, publicKey: k0.publicKey, retiredAt: AT },
        { kid: k0.kid, publicKey: k0.publicKey, retiredAt: '2027-01-01T00:00:00.000Z' },
      ]),
    );
    expect(out).toEqual([{ kid: k0.kid, publicKey: k0.publicKey, retiredAt: AT }]);
  });

  it('R10-2d an entry for the active key is not listed as retired', () => {
    const k1 = pub(TEST_ATTESTATION_SEED_HEX);
    const k0 = pub(TEST_ATTESTATION_SEED_HEX_K0);
    const retired = parseRetiredDoorKeys(
      env([
        { kid: k1.kid, publicKey: k1.publicKey, retiredAt: AT },
        { kid: k0.kid, publicKey: k0.publicKey, retiredAt: AT },
      ]),
    );
    const file = buildDoorKeysFile({ kid: k1.kid, publicKey: k1.raw }, retired);
    expect(file.keys.map((k) => k.kid)).toEqual([k1.kid]);
    expect(file.retired.map((k) => k.kid)).toEqual([k0.kid]);
  });

  it.each(['2026-02-31T00:00:00.000Z', '2026-13-01T00:00:00Z', '2026-12-14T24:00:00Z', '2026-12-14'])(
    'R10-2e a date that is not a real instant (%s) is dropped',
    (when) => {
      const k0 = pub(TEST_ATTESTATION_SEED_HEX_K0);
      expect(parseRetiredDoorKeys(env([{ kid: k0.kid, publicKey: k0.publicKey, retiredAt: when }]))).toEqual([]);
    },
  );

  it('R10-2f one env value is parsed and warned about once, however often it is read', () => {
    const raw = 'not json, read ' + ++n;
    for (let i = 0; i < 5; i++) expect(parseRetiredDoorKeys(raw)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    parseRetiredDoorKeys(raw + ' changed');
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
