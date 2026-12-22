/**
 * Tests for src/lib/api-helpers.ts
 * Covers: success/error responses, sanitization, Bitcoin address validation, BIP-322 signature verification
 */

import { VALID_ADDRESSES, INVALID_ADDRESSES, MOCK_SIGNATURE } from '../fixtures';

// Mock the BIP-322 verifier before importing the module
jest.mock('@/lib/bip322-verify', () => ({
  verifyBip322Signature: jest.fn(),
}));

// Mock next/server
jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
      body,
      status: init?.status ?? 200,
      headers: init?.headers ?? {},
      json: async () => body,
    }),
  },
}));

import {
  success,
  error,
  sanitizeString,
  isValidBitcoinAddress,
  verifyWalletSignature,
  GENERIC_SERVER_ERROR,
} from '@/lib/api-helpers';

/** The mocked NextResponse.json result, typed for the error() cases. */
type MockRes = {
  body: { success: boolean; error: string; requestId?: string };
  status: number;
  headers: Record<string, string>;
};
const asRes = (r: unknown) => r as MockRes;

// `process.env.NODE_ENV` is typed readonly, but these cases need to observe
// real production behaviour rather than a stubbed flag.
function setNodeEnv(value: string | undefined) {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
}

describe('api-helpers', () => {
  describe('success()', () => {
    it('returns success response with data', () => {
      const res = success({ foo: 'bar' }) as any;
      expect(res.body).toEqual({ success: true, data: { foo: 'bar' } });
      expect(res.status).toBe(200);
    });

    it('accepts custom status code', () => {
      const res = success({ created: true }, 201) as any;
      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
    });

    it('handles null data', () => {
      const res = success(null) as any;
      expect(res.body).toEqual({ success: true, data: null });
    });

    it('handles array data', () => {
      const res = success([1, 2, 3]) as any;
      expect(res.body.data).toEqual([1, 2, 3]);
    });
  });

  describe('error()', () => {
    it('returns error response with message', () => {
      const res = error('Something went wrong') as any;
      expect(res.body).toEqual({ success: false, error: 'Something went wrong' });
      expect(res.status).toBe(400);
    });

    it('accepts custom status code', () => {
      const res = error('Not found', 404) as any;
      expect(res.status).toBe(404);
    });

    describe('5xx (M3: never a caught exception text)', () => {
      let errSpy: jest.SpyInstance;
      let warnSpy: jest.SpyInstance;
      beforeEach(() => {
        errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });
      afterEach(() => {
        errSpy.mockRestore();
        warnSpy.mockRestore();
      });

      it.each(['production', 'development', 'test'])(
        'sends the generic message and a request id on a 500 (NODE_ENV=%s)',
        (env) => {
          const origEnv = process.env.NODE_ENV;
          setNodeEnv(env);
          try {
            const res = asRes(error('connect ECONNREFUSED db.internal:5432', 500));
            expect(res.status).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe(GENERIC_SERVER_ERROR);
            expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
            expect(typeof res.body.requestId).toBe('string');
            expect(String(res.body.requestId).length).toBeGreaterThanOrEqual(8);
            expect(res.headers['X-Request-Id']).toBe(res.body.requestId);
          } finally {
            setNodeEnv(origEnv);
          }
        }
      );

      it('logs the real message under the same request id', () => {
        const cause = new Error('relation "Secret" does not exist');
        const res = asRes(error('relation "Secret" does not exist', 500, { cause }));
        expect(errSpy).toHaveBeenCalledTimes(1);
        const [tag, line] = errSpy.mock.calls[0];
        expect(tag).toBe('[api-error]');
        const entry = JSON.parse(line);
        expect(entry).toMatchObject({
          event: 'api_error',
          requestId: res.body.requestId,
          status: 500,
          exposed: false,
          message: 'relation "Secret" does not exist',
        });
        expect(entry.cause).toContain('relation "Secret" does not exist');
      });

      it('gives every failure its own request id', () => {
        const a = asRes(error('x', 500));
        const b = asRes(error('x', 500));
        expect(a.body.requestId).not.toBe(b.body.requestId);
      });

      it('masks 502, 503 and 504 the same way', () => {
        for (const status of [502, 503, 504]) {
          const res = asRes(error('upstream said: token=abc', status));
          expect(res.status).toBe(status);
          expect(res.body.error).toBe(GENERIC_SERVER_ERROR);
        }
      });

      // Round 2: error() runs inside a route's catch block, so its logging must not throw.
      it.each([
        ['a null-prototype object', () => Object.create(null)],
        ['a throwing toString', () => ({ toString: () => { throw new Error('boom'); } })],
        ['an Error with a non-string message', () => Object.assign(new Error('x'), { message: { toString: () => { throw new Error('boom'); } }, stack: undefined })],
        ['a Proxy whose getters throw', () => new Proxy({}, { get: () => { throw new Error('trap'); }, getPrototypeOf: () => { throw new Error('trap'); } })],
      ])('still answers the generic 500 when the cause is %s', (_label, make) => {
        const res = asRes(error('db failed', 500, { cause: make() }));
        expect(res.status).toBe(500);
        expect(res.body.error).toBe(GENERIC_SERVER_ERROR);
        expect(typeof res.body.requestId).toBe('string');
        expect(errSpy).toHaveBeenCalledTimes(1);
        expect(typeof JSON.parse(errSpy.mock.calls[0][1]).cause).toBe('string');
      });

      it('caps the logged cause and message at about 2,000 characters', () => {
        const huge = 'Invalid `prisma.user.create()` invocation: ' + 'x'.repeat(10_000);
        error(huge, 500, { cause: new Error(huge) });
        const entry = JSON.parse(errSpy.mock.calls[0][1]);
        expect(entry.cause.length).toBeLessThanOrEqual(2_050);
        expect(entry.message.length).toBeLessThanOrEqual(2_050);
        expect(entry.cause).toContain('chars]');
      });

      it('keeps a deliberate caller-facing 5xx message with expose, plus a request id', () => {
        const msg = 'On-chain ownership could not be confirmed right now. Retry shortly.';
        const res = asRes(error(msg, 503, { expose: true }));
        expect(res.status).toBe(503);
        expect(res.body).toEqual({ success: false, error: msg, requestId: res.body.requestId });
        expect(typeof res.body.requestId).toBe('string');
        expect(errSpy).not.toHaveBeenCalled();
        expect(JSON.parse(warnSpy.mock.calls[0][1])).toMatchObject({ exposed: true, status: 503 });
      });
    });

    it('leaves a 4xx body exactly as before (no request id, no log)', () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const res = asRes(error('Block height must be a positive integer', 400));
      expect(res.body).toEqual({ success: false, error: 'Block height must be a positive integer' });
      expect(errSpy).not.toHaveBeenCalled();
      errSpy.mockRestore();
    });

    it('does not mask 4xx errors in production', () => {
      const origEnv = process.env.NODE_ENV;
      setNodeEnv('production');
      const res = error('Bad request details', 400) as any;
      expect(res.body.error).toBe('Bad request details');
      setNodeEnv(origEnv);
    });
  });

  describe('sanitizeString()', () => {
    it('trims whitespace', () => {
      expect(sanitizeString('  hello  ')).toBe('hello');
    });

    it('removes HTML tags', () => {
      expect(sanitizeString('<script>alert("xss")</script>hello')).toBe('alert("xss")hello');
    });

    it('truncates to default max length', () => {
      const long = 'a'.repeat(600);
      expect(sanitizeString(long).length).toBe(500);
    });

    it('truncates to custom max length', () => {
      expect(sanitizeString('hello world', 5)).toBe('hello');
    });

    it('handles nested HTML', () => {
      expect(sanitizeString('<div><p>text</p></div>')).toBe('text');
    });

    it('handles empty string', () => {
      expect(sanitizeString('')).toBe('');
    });

    it('removes img tags with onerror XSS', () => {
      expect(sanitizeString('<img src=x onerror=alert(1)>')).toBe('');
    });
  });

  describe('isValidBitcoinAddress()', () => {
    it('accepts valid SegWit address (bc1q)', () => {
      expect(isValidBitcoinAddress(VALID_ADDRESSES.segwit)).toBe(true);
    });

    it('accepts valid taproot address (bc1p)', () => {
      expect(isValidBitcoinAddress(VALID_ADDRESSES.taproot)).toBe(true);
    });

    it('accepts valid legacy address (1...)', () => {
      expect(isValidBitcoinAddress(VALID_ADDRESSES.legacy)).toBe(true);
    });

    it('accepts valid P2SH address (3...)', () => {
      expect(isValidBitcoinAddress(VALID_ADDRESSES.p2sh)).toBe(true);
    });

    it.each(INVALID_ADDRESSES)('rejects invalid address: "%s"', (addr) => {
      expect(isValidBitcoinAddress(addr)).toBe(false);
    });

    it('rejects Ethereum addresses', () => {
      expect(isValidBitcoinAddress('0x742d35Cc6634C0532925a3b844Bc9e7595f2bD28')).toBe(false);
    });
  });

  describe('verifyWalletSignature()', () => {
    const { verifyBip322Signature } = require('@/lib/bip322-verify');

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('returns false for empty address', () => {
      expect(verifyWalletSignature('', 'message', 'sig')).toBe(false);
    });

    it('returns false for empty message', () => {
      expect(verifyWalletSignature(VALID_ADDRESSES.segwit, '', 'sig')).toBe(false);
    });

    it('returns false for empty signature', () => {
      expect(verifyWalletSignature(VALID_ADDRESSES.segwit, 'message', '')).toBe(false);
    });

    it('delegates to the BIP-322 verifier for valid inputs', () => {
      verifyBip322Signature.mockReturnValue(true);
      const result = verifyWalletSignature(VALID_ADDRESSES.segwit, 'test message', MOCK_SIGNATURE);
      expect(result).toBe(true);
      expect(verifyBip322Signature).toHaveBeenCalledWith(
        VALID_ADDRESSES.segwit,
        'test message',
        MOCK_SIGNATURE
      );
    });

    it('returns false when the verifier returns false', () => {
      verifyBip322Signature.mockReturnValue(false);
      expect(verifyWalletSignature(VALID_ADDRESSES.segwit, 'msg', 'bad-sig')).toBe(false);
    });

    it('SECURITY: returns false on verifier exception (no fallback for taproot)', () => {
      verifyBip322Signature.mockImplementation(() => {
        throw new Error('Taproot not supported');
      });
      const result = verifyWalletSignature(VALID_ADDRESSES.taproot, 'msg', MOCK_SIGNATURE);
      expect(result).toBe(false);
    });

    it('SECURITY: does NOT accept any 64-byte base64 as valid (audit finding)', () => {
      // This tests the critical security fix: previously ANY 64-byte base64 string
      // would pass as a valid taproot signature, enabling complete auth bypass
      verifyBip322Signature.mockImplementation(() => {
        throw new Error('Taproot address not supported');
      });
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();
      const fakeSignature = Buffer.alloc(64).toString('base64');
      expect(verifyWalletSignature(VALID_ADDRESSES.taproot, 'msg', fakeSignature)).toBe(false);
      consoleSpy.mockRestore();
    });
  });
});
