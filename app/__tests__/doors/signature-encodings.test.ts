/**
 * The door's two signature checks (the visitor's knock, the owner's guest pass)
 * read the encodings real wallets emit: one valid BIP-322 signature is accepted
 * as standard base64, as hex (Leather) and as base64url; a signature over
 * another message or by another address is refused in all three; garbage is a
 * clean refusal, never a throw. Real keys and real signatures from the repo's
 * own independent signer (__tests__/helpers/wallet-sim.ts, throwaway keys made
 * per run); the real verifier (`@/lib/bip322`, `@/lib/bip322-verify`) is not
 * mocked. The service runs on an in-memory DoorDb; only the live ownership
 * lookup is mocked (the door's holder is the owner wallet).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

jest.mock('next/server', () => ({
  NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) },
  NextRequest: class {},
}));
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: {} }));
const mockLiveOwner = { address: '' };
jest.mock('@/lib/ownership-gate', () => ({
  requireLiveBlockOwner: async (wallet: string) =>
    wallet === mockLiveOwner.address
      ? { ok: true, status: 200, walletAddress: wallet }
      : { ok: false, status: 403, code: 'ownership_lost', reason: 'Block is not held by this wallet on-chain.' },
  requireVerifiedBlock: async () => ({ ok: false, status: 403 }),
}));

import { getDoorVisitLogs, issueDoorChallenge, loggableRowProblem, openDoor, type DoorDb } from '@/lib/doors/server';
import { cutCodePoints, evaluateDoorPolicy } from '@/lib/doors/policy';
import { buildPassMessage } from '@/lib/doors/crypto';
import { verifiedBip322Signature, verifyBip322 } from '@/lib/bip322';
import { verifyBip322Signature } from '@/lib/bip322-verify';
import { makeWallet, sign, type SimWallet } from '../helpers/wallet-sim';
import { TEST_ATTESTATION_SEED_HEX } from '../app/doors-ui-fixtures';

// Round 8: visits need the attestation key (a made-up test seed, never a real key).
beforeAll(() => {
  process.env.BG_DOOR_ATTESTATION_KEY = TEST_ATTESTATION_SEED_HEX;
});
afterAll(() => {
  delete process.env.BG_DOOR_ATTESTATION_KEY;
});

const HEIGHT = 720143;
const DOOR_ID = 'door_sig_test_1';

/** In-memory DoorDb: one door, the challenge table, the visit log. */
function memoryDb(policyOwnerAddress: string): DoorDb {
  const door = {
    id: DOOR_ID,
    blockHeight: HEIGHT,
    parcelTxIndex: 3,
    label: 'Front gate',
    policyOwnerAddress,
    allowList: [] as string[],
    revokedPassIds: [] as string[],
    insidePayload: null,
    posX: 0,
    posY: 0,
    posZ: 0,
    rotY: 0,
    widthM: 1.2,
    heightM: 2.2,
    enabled: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const challenges: any[] = [];
  const logs: any[] = [];
  const db: any = {
    parcelDoor: {
      findUnique: async ({ where }: any) => (where.id === door.id ? { ...door } : null),
      findMany: async () => [],
      count: async () => 1,
      create: async () => door,
      update: async () => door,
    },
    challenge: {
      create: async ({ data }: any) => {
        rejectNul(data);
        challenges.push({ ...data, consumedAt: null });
        return data;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const c of challenges) {
          if (c.challenge !== where.challenge || c.address !== where.address || c.purpose !== where.purpose) continue;
          if (c.consumedAt !== null || !(c.expiresAt > where.expiresAt.gt)) continue;
          Object.assign(c, data);
          count += 1;
        }
        return { count };
      },
    },
    __logs: logs,
    __challenges: challenges,
    doorVisitLog: {
      findFirst: async ({ where, orderBy }: any) => {
        let rows = logs.filter((r) => r.doorId === where.doorId && (where.seq === undefined || r.seq === where.seq));
        if (orderBy?.seq === 'desc') rows = rows.sort((a, b) => b.seq - a.seq);
        return rows[0] ? { seq: rows[0].seq, entryHash: rows[0].entryHash } : null;
      },
      findMany: async ({ where, orderBy, take }: any) => {
        let rows = logs.filter(
          (r) =>
            r.doorId === where.doorId &&
            (where.seq?.gt === undefined || r.seq > where.seq.gt) &&
            (where.seq?.lt === undefined || r.seq < where.seq.lt),
        );
        rows = rows.sort((a, b) => (orderBy?.seq === 'desc' ? b.seq - a.seq : a.seq - b.seq));
        return rows.slice(0, take).map((r) => ({ ...r }));
      },
      create: async ({ data }: any) => {
        rejectNul(data);
        logs.push({ ...data });
        return data;
      },
    },
    $queryRaw: async () => [{ id: door.id }],
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(db),
  };
  return db as DoorDb;
}

/**
 * A taproot wallet and its signature over `message` whose base64 holds '+' or '/', so its base64url spelling differs
 * (Schnorr signing here uses fresh aux randomness, so a retry gives a new signature; with no wallet given, a new key).
 * Throws rather than return a signature without them: the base64url tests can never quietly equal the base64 ones.
 */
function signedBy(message: string, wallet?: SimWallet): { wallet: SimWallet; sig: string } {
  for (let i = 0; i < 200; i++) {
    const w = wallet ?? makeWallet('p2tr');
    const sig = sign(w.privKey, w.address, message);
    if (/[+/]/.test(sig)) return { wallet: w, sig };
  }
  throw new Error('no signature with + or / in 200 tries');
}

const logsOf = (db: DoorDb) => (db as any).__logs as any[];
const challengesOf = (db: DoorDb) => (db as any).__challenges as any[];

/**
 * Postgres `text` cannot hold U+0000, and a lone surrogate is not valid UTF-8: an insert carrying either fails
 * (the double throws the same way).
 */
function rejectNul(data: Record<string, unknown>) {
  for (const v of Object.values(data)) {
    if (typeof v !== 'string') continue;
    if (v.includes('\u0000')) throw new Error('invalid byte sequence for encoding "UTF8": 0x00');
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)) {
      throw new Error('invalid byte sequence for encoding "UTF8": lone surrogate');
    }
  }
}

const ENCODINGS: Record<string, (b64: string) => string> = {
  base64: (b) => b,
  hex: (b) => Buffer.from(b, 'base64').toString('hex'),
  base64url: (b) => b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
};

// Control characters other than wrapping whitespace are refused earlier, with 400 (round 9 tests below).
const GARBAGE = ['!!!', 'zz', '00', 'a'.repeat(4096), Buffer.alloc(64, 7).toString('base64'), ' \n\t '];

async function knockMessageFor(db: DoorDb, visitor: string): Promise<string> {
  const ch = await issueDoorChallenge({ blockHeight: HEIGHT, doorId: DOOR_ID, visitorAddress: visitor }, db);
  if (!ch.ok) throw new Error(`challenge failed: ${ch.error}`);
  return ch.data.knockMessage;
}

describe('knock signature (server.ts openDoor step 3)', () => {
  it.each(Object.keys(ENCODINGS))('a valid knock signature in %s opens the door for the holder', async (enc) => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const { sig } = signedBy(knockMessage, owner);
    const res = await openDoor(
      { blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: ENCODINGS[enc](sig) } },
      db,
    );
    expect(res).toMatchObject({ ok: true, status: 200, data: { open: true, authMethod: 'owner' } });
  });

  it.each(Object.keys(ENCODINGS))('a signature over another message, or by another address, is refused in %s (401)', async (enc) => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const otherMessage = signedBy(knockMessage.replace('Door: ', 'Door: x'), owner).sig;
    const otherAddress = signedBy(knockMessage).sig;
    for (const sig of [otherMessage, otherAddress]) {
      const res = await openDoor(
        { blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: ENCODINGS[enc](sig) } },
        db,
      );
      expect(res).toEqual({ ok: false, status: 401, error: 'Invalid visitor BIP-322 signature', code: 'invalid_signature' });
    }
  });

  it('garbage signatures are a 401 invalid_signature, never a throw', async () => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    for (const sig of GARBAGE) {
      const res = await openDoor({ blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: sig } }, db);
      expect(res).toEqual({ ok: false, status: 401, error: 'Invalid visitor BIP-322 signature', code: 'invalid_signature' });
    }
  });
});

describe('guest pass signature (server.ts openDoor, the pass branch)', () => {
  /** A guest (not the holder) knocks with a valid base64 knock signature and a pass whose owner signature is `ownerSig`. */
  async function guestWithPass(owner: SimWallet, guest: SimWallet, ownerSig: (passText: string) => string) {
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, guest.address);
    const fields = {
      v: 1 as const,
      blockHeight: HEIGHT,
      parcelTxIndex: 3,
      doorId: DOOR_ID,
      visitorAddress: guest.address,
      ownerAddress: owner.address,
      passId: 'pass_sig_test_1',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const pass = { ...fields, ownerSignature: ownerSig(buildPassMessage(fields)) };
    return openDoor(
      {
        blockHeight: HEIGHT,
        doorId: DOOR_ID,
        body: { visitorAddress: guest.address, knockMessage, visitorSignature: sign(guest.privKey, guest.address, knockMessage), pass },
      },
      db,
    );
  }

  it.each(Object.keys(ENCODINGS))('a valid pass signature in %s lets the guest in (owner_pass)', async (enc) => {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    const res = await guestWithPass(owner, guest, (text) => ENCODINGS[enc](signedBy(text, owner).sig));
    expect(res).toMatchObject({ ok: true, status: 200, data: { open: true, authMethod: 'owner_pass' } });
  });

  it.each(Object.keys(ENCODINGS))('a pass signed over another text, or by another address, is refused in %s (403)', async (enc) => {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    const otherText = await guestWithPass(owner, guest, (text) => ENCODINGS[enc](signedBy(text + ' ', owner).sig));
    const otherAddress = await guestWithPass(owner, guest, (text) => ENCODINGS[enc](signedBy(text).sig));
    for (const res of [otherText, otherAddress]) {
      expect(res).toEqual({ ok: false, status: 403, error: 'Guest pass owner signature is invalid', code: 'door_denied' });
    }
  });

  it('garbage pass signatures are a 403 door_denied, never a throw', async () => {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    for (const sig of GARBAGE.filter((g) => g.trim() !== '')) {
      const res = await guestWithPass(owner, guest, () => sig);
      expect(res).toEqual({ ok: false, status: 403, error: 'Guest pass owner signature is invalid', code: 'door_denied' });
    }
  });
});

describe('round 6: replay, wrapped input, base64url certainty', () => {
  it('R6-a a spent knock is refused in every spelling: base64 opens, then the same message in hex and base64url is invalid_nonce', async () => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const { sig } = signedBy(knockMessage, owner);
    const open = (visitorSignature: string) =>
      openDoor({ blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature } }, db);
    expect(await open(ENCODINGS.base64(sig))).toMatchObject({ ok: true, status: 200 });
    for (const enc of ['hex', 'base64url', 'base64']) {
      expect(await open(ENCODINGS[enc](sig))).toEqual({
        ok: false,
        status: 401,
        error: 'Invalid, expired, or already-used challenge nonce',
        code: 'invalid_nonce',
      });
    }
    expect(logsOf(db)).toHaveLength(1);
  });

  it('R6-b a valid signature wrapped with newlines and spaces is accepted', async () => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const { sig } = signedBy(knockMessage, owner);
    const wrapped = `  ${sig.slice(0, 20)}\n${sig.slice(20, 50)} \r\n\t${sig.slice(50)}\n`;
    const res = await openDoor({ blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: wrapped } }, db);
    expect(res).toMatchObject({ ok: true, status: 200, data: { open: true } });
  });

  it('R6-c the signatures behind the base64url tests really differ from their base64 spelling', () => {
    for (let i = 0; i < 5; i++) {
      const { sig } = signedBy(`message ${i}`);
      expect(sig).toMatch(/[+/]/);
      expect(ENCODINGS.base64url(sig)).not.toBe(sig);
    }
  });
});

describe('round 6: the log keeps one spelling (standard base64) of the signature that verified', () => {
  it('R6-d verifiedBip322Signature returns the same standard base64 for base64, hex, base64url and wrapped input; null when invalid', () => {
    const w = makeWallet('p2tr');
    const msg = 'Block Genomics canonical signature test';
    const { sig } = signedBy(msg, w);
    for (const input of [sig, ENCODINGS.hex(sig), ENCODINGS.base64url(sig), `${sig.slice(0, 30)}\n ${sig.slice(30)}`]) {
      expect(verifiedBip322Signature(w.address, msg, input)).toBe(sig);
      expect(verifyBip322(w.address, msg, input)).toBe(true);
    }
    expect(verifyBip322Signature(w.address, msg, sig)).toBe(true);
    for (const bad of [signedBy(msg).sig, signedBy(`${msg}!`, w).sig, '!!!', '']) {
      expect(verifiedBip322Signature(w.address, msg, bad)).toBeNull();
      expect(verifyBip322(w.address, msg, bad)).toBe(false);
    }
  });

  it.each(['hex', 'base64url'])('R6-e a knock sent in %s is logged, hashed and returned in base64, and the chain still checks out', async (enc) => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const { sig } = signedBy(knockMessage, owner);
    const sent = ENCODINGS[enc](sig);
    expect(sent).not.toBe(sig);
    const res = await openDoor({ blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: sent } }, db);
    if (!res.ok) throw new Error(`open failed: ${res.error}`);
    const [row] = logsOf(db);
    expect(row.visitorSignature).toBe(sig);
    expect(verifyBip322Signature(owner.address, knockMessage, row.visitorSignature)).toBe(true);
    expect(res.data.receipt.visitorSignature).toBe(sig);
    expect(res.data.receipt.entryHash).toBe(row.entryHash);

    const page = await getDoorVisitLogs({ blockHeight: HEIGHT, doorId: DOOR_ID, after: null, limit: 10 }, db);
    if (!page.ok) throw new Error(`log failed: ${page.error}`);
    expect(page.data.chainValid).toBe(true);
    expect(page.data.logs[0].visitorSignature).toBe(sig);
    const newest = await getDoorVisitLogs({ blockHeight: HEIGHT, doorId: DOOR_ID, after: null, limit: 10, order: 'desc' }, db);
    if (!newest.ok) throw new Error(`log failed: ${newest.error}`);
    expect(newest.data.chainValid).toBe(true);
  });

  it('R6-f a guest pass signed in hex is logged in base64, and the logged value verifies with the strict verifier', async () => {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, guest.address);
    const fields = {
      v: 1 as const,
      blockHeight: HEIGHT,
      parcelTxIndex: 3,
      doorId: DOOR_ID,
      visitorAddress: guest.address,
      ownerAddress: owner.address,
      passId: 'pass_sig_test_2',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const passText = buildPassMessage(fields);
    const { sig } = signedBy(passText, owner);
    const res = await openDoor(
      {
        blockHeight: HEIGHT,
        doorId: DOOR_ID,
        body: {
          visitorAddress: guest.address,
          knockMessage,
          visitorSignature: sign(guest.privKey, guest.address, knockMessage),
          pass: { ...fields, ownerSignature: ENCODINGS.hex(sig) },
        },
      },
      db,
    );
    expect(res).toMatchObject({ ok: true, data: { authMethod: 'owner_pass' } });
    const [row] = logsOf(db);
    expect(row.passSignature).toBe(sig);
    expect(verifyBip322Signature(owner.address, passText, row.passSignature)).toBe(true);
    const page = await getDoorVisitLogs({ blockHeight: HEIGHT, doorId: DOOR_ID, after: null, limit: 10 }, db);
    if (!page.ok) throw new Error(`log failed: ${page.error}`);
    expect(page.data.chainValid).toBe(true);
    expect(page.data.logs[0].passSignature).toBe(sig);
  });
});

describe('round 9: control characters and unverified pass signatures (database double rejects U+0000 like Postgres)', () => {
  const INVALID_CHARS = {
    ok: false,
    status: 400,
    error: 'Knock and pass fields must not contain control characters or broken Unicode',
    code: 'invalid_characters',
  };

  async function strangerWithPass(passOver: Record<string, unknown>, sigOver?: string) {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, guest.address);
    const fields = {
      v: 1 as const,
      blockHeight: HEIGHT,
      parcelTxIndex: 3,
      doorId: DOOR_ID,
      visitorAddress: guest.address,
      ownerAddress: owner.address,
      passId: 'pass_r9_1',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const pass = { ...fields, ownerSignature: 'not-a-signature', ...passOver };
    const res = await openDoor(
      {
        blockHeight: HEIGHT,
        doorId: DOOR_ID,
        body: { visitorAddress: guest.address, knockMessage, visitorSignature: sigOver ?? sign(guest.privKey, guest.address, knockMessage), pass },
      },
      db,
    );
    return { res, db, owner, guest, knockMessage, fields };
  }

  it('R9-1a pass.ownerSignature "\\u0000": 400 before the challenge is consumed; no row, the nonce still unspent', async () => {
    const { res, db } = await strangerWithPass({ ownerSignature: '\u0000' });
    expect(res).toEqual(INVALID_CHARS);
    expect(challengesOf(db)).toHaveLength(1);
    expect(challengesOf(db)[0].consumedAt).toBeNull();
    expect(logsOf(db)).toHaveLength(0);
  });

  it.each([
    ['passId with U+0001', { passId: 'pass\u0001' }],
    ['passId with a lone high surrogate', { passId: 'pass\uD800x' }],
    ['ownerAddress with DEL', { ownerAddress: 'bc1q\u007f' }],
    ['expiresAt with U+0085 (C1)', { expiresAt: '2030-01-01T00:00:00.000Z\u0085' }],
    ['ownerSignature with U+0007', { ownerSignature: 'AAAA\u0007' }],
  ])('R9-1b %s: 400, challenge unspent', async (_n, over) => {
    const { res, db } = await strangerWithPass(over as Record<string, unknown>);
    expect(res).toEqual(INVALID_CHARS);
    expect(challengesOf(db)[0].consumedAt).toBeNull();
  });

  it('R9-1c a valid knock signature with a U+0000 inside: 400 (it is never stored, but the field is refused)', async () => {
    const owner = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, owner.address);
    const { sig } = signedBy(knockMessage, owner);
    const res = await openDoor(
      { blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: owner.address, knockMessage, visitorSignature: `${sig.slice(0, 10)}\u0000${sig.slice(10)}` } },
      db,
    );
    expect(res).toEqual(INVALID_CHARS);
    expect(challengesOf(db)[0].consumedAt).toBeNull();
  });

  it('R9-1d an unverified pass signature is logged as sha256:<hex of its UTF-8 bytes>, not raw', async () => {
    const sent = 'A'.repeat(4000);
    const { res, db } = await strangerWithPass({ ownerSignature: sent });
    expect(res).toMatchObject({ ok: false, status: 403, code: 'door_denied' });
    const [row] = logsOf(db);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expected = 'sha256:' + require('node:crypto').createHash('sha256').update(sent, 'utf8').digest('hex');
    expect(row.passSignature).toBe(expected);
    expect(row.passSignature).toHaveLength(71);
  });

  it('R9-1e a verified pass signature is still logged as canonical base64 (round 7 unchanged)', async () => {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, guest.address);
    const fields = {
      v: 1 as const,
      blockHeight: HEIGHT,
      parcelTxIndex: 3,
      doorId: DOOR_ID,
      visitorAddress: guest.address,
      ownerAddress: owner.address,
      passId: 'pass_r9_2',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const { sig } = signedBy(buildPassMessage(fields), owner);
    const res = await openDoor(
      {
        blockHeight: HEIGHT,
        doorId: DOOR_ID,
        body: { visitorAddress: guest.address, knockMessage, visitorSignature: sign(guest.privKey, guest.address, knockMessage), pass: { ...fields, ownerSignature: ENCODINGS.hex(sig) } },
      },
      db,
    );
    expect(res).toMatchObject({ ok: true, data: { authMethod: 'owner_pass' } });
    expect(logsOf(db)[0].passSignature).toBe(sig);
  });
});

describe('round 10: no pass field is ever cut in half (straddling surrogate pair)', () => {
  const EMOJI = '\u{1F600}'; // one code point, two UTF-16 units
  const STRADDLE = 'a'.repeat(127) + EMOJI; // 129 units: a cut at 128 would leave a lone high surrogate

  async function strangerPass(over: Record<string, unknown>) {
    const owner = makeWallet('p2tr');
    const guest = makeWallet('p2tr');
    mockLiveOwner.address = owner.address;
    const db = memoryDb(owner.address);
    const knockMessage = await knockMessageFor(db, guest.address);
    const pass = {
      v: 1,
      blockHeight: HEIGHT,
      parcelTxIndex: 3,
      doorId: DOOR_ID,
      visitorAddress: guest.address,
      ownerAddress: owner.address,
      passId: 'pass_r10',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      ownerSignature: 'not-a-signature',
      ...over,
    };
    const res = await openDoor(
      { blockHeight: HEIGHT, doorId: DOOR_ID, body: { visitorAddress: guest.address, knockMessage, visitorSignature: sign(guest.privKey, guest.address, knockMessage), pass } },
      db,
    );
    return { res, db };
  }

  const TOO_LONG = {
    ok: false,
    status: 400,
    error: 'pass.passId and pass.ownerAddress must be at most 128 characters',
    code: 'pass_field_too_long',
  };

  it('R10-1a passId of 127 letters and an emoji (129 units): 400 before the challenge is consumed, no row', async () => {
    const { res, db } = await strangerPass({ passId: STRADDLE });
    expect(res).toEqual(TOO_LONG);
    expect(challengesOf(db)[0].consumedAt).toBeNull();
    expect(logsOf(db)).toHaveLength(0);
  });

  it('R10-1b ownerAddress of 129 units ending in an emoji: 400, challenge unspent', async () => {
    const { res, db } = await strangerPass({ ownerAddress: 'bc1q' + 'a'.repeat(123) + EMOJI });
    expect(res).toEqual(TOO_LONG);
    expect(challengesOf(db)[0].consumedAt).toBeNull();
  });

  it('R10-1c a 128-unit passId ending in an emoji is logged whole (refused visit, row written)', async () => {
    const id = 'a'.repeat(126) + EMOJI;
    const { res, db } = await strangerPass({ passId: id });
    expect(res).toMatchObject({ ok: false, status: 403, code: 'door_denied' });
    expect(logsOf(db)[0].passId).toBe(id);
  });

  it('R10-1d the policy audit cut never splits a pair (code-point safe), called directly', () => {
    const out = evaluateDoorPolicy({
      door: { id: DOOR_ID, blockHeight: HEIGHT, parcelTxIndex: 3, enabled: true, allowList: [], revokedPassIds: [], policyOwnerAddress: 'bc1qx' } as any,
      visitorAddress: 'bc1qvisitor',
      pass: { passId: STRADDLE, ownerAddress: 'bc1q' + 'b'.repeat(123) + EMOJI, ownerSignature: 'x' } as any,
      nowMs: Date.now(),
      visitorOwnership: 'not_owner',
    });
    expect(out).toMatchObject({ status: 'deny' });
    const o = out as { passId: string; passOwnerAddress: string };
    expect(o.passId).toBe('a'.repeat(127));
    expect(o.passOwnerAddress).toBe('bc1q' + 'b'.repeat(123));
    expect(cutCodePoints(STRADDLE, 128)).toBe('a'.repeat(127));
    expect(cutCodePoints('ab', 128)).toBe('ab');
  });

  it('R10-1e the last guard before the insert names the field with a lone surrogate or a control character', () => {
    expect(loggableRowProblem({ passId: 'x\uD83D', knockMessage: 'a\nb' })).toBe('passId');
    expect(loggableRowProblem({ passOwnerAddress: '\uDE00x' })).toBe('passOwnerAddress');
    expect(loggableRowProblem({ visitorSignature: 'ab\u0000' })).toBe('visitorSignature');
    expect(loggableRowProblem({ passSignature: 'a\nb' })).toBe('passSignature');
    expect(loggableRowProblem({ knockMessage: 'line1\nline2', passId: 'a' + EMOJI, seq: 1, occurredAt: new Date() })).toBeNull();
  });
});
