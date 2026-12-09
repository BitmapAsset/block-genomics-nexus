/**
 * jsdom test environments have no TextEncoder/TextDecoder. @noble/curves encodes
 * constants at module load, so any jsdom suite that imports GlobalWalletContext
 * (which imports e2e-crypto) fails before its first test without this. The node
 * environment already has both, so this only fills a gap and never replaces them.
 */
import { TextDecoder, TextEncoder } from 'util';

const g = globalThis as unknown as { TextEncoder?: unknown; TextDecoder?: unknown };
if (typeof g.TextEncoder === 'undefined') g.TextEncoder = TextEncoder;
if (typeof g.TextDecoder === 'undefined') g.TextDecoder = TextDecoder;
