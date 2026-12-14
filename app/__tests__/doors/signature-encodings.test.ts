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

import { issueDoorChallenge, openDoor, type DoorDb } from '@/lib/doors/server';
import { buildPassMessage } from '@/lib/doors/crypto';
import { makeWallet, sign, type SimWallet } from '../helpers/wallet-sim';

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
    doorVisitLog: {
      findFirst: async ({ where, orderBy }: any) => {
        let rows = logs.filter((r) => r.doorId === where.doorId && (where.seq === undefined || r.seq === where.seq));
        if (orderBy?.seq === 'desc') rows = rows.sort((a, b) => b.seq - a.seq);
        return rows[0] ? { seq: rows[0].seq, entryHash: rows[0].entryHash } : null;
      },
      findMany: async () => [],
      create: async ({ data }: any) => {
        logs.push({ ...data });
        return data;
      },
    },
    $queryRaw: async () => [{ id: door.id }],
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(db),
  };
  return db as DoorDb;
}

/** A taproot wallet and its signature over `message`, retried until the base64 holds '+' or '/', so base64url differs. */
function signedBy(message: string, wallet?: SimWallet): { wallet: SimWallet; sig: string } {
  for (let i = 0; i < 40; i++) {
    const w = wallet ?? makeWallet('p2tr');
    const sig = sign(w.privKey, w.address, message);
    if (/[+/]/.test(sig) || i === 39) return { wallet: w, sig };
  }
  throw new Error('unreachable');
}

const ENCODINGS: Record<string, (b64: string) => string> = {
  base64: (b) => b,
  hex: (b) => Buffer.from(b, 'base64').toString('hex'),
  base64url: (b) => b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
};

const GARBAGE = ['!!!', 'zz', '00', 'a'.repeat(4096), '\u0000\u0001', Buffer.alloc(64, 7).toString('base64'), ' \n\t '];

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
