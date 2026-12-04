/**
 * Every place in ParcelView that asks a wallet for a signature goes through
 * signWithStoredWallet (wallet-utils), so Xverse, Magic Eden, Leather and OKX
 * owners sign with their own wallet and UniSat owners keep the plain
 * unisat.signMessage(message) call (pinned in sign-with-stored-wallet.test.ts).
 *
 * This is a source check: ParcelView is too large to render in jest with its
 * 3D scene, contexts and fetches. It reads the file and pins the wiring of each
 * signing place, and that an empty answer is never sent to the server.
 */
import { readFileSync } from 'fs';
import path from 'path';

const src = readFileSync(path.join(__dirname, '../../src/components/nexus/ParcelView.tsx'), 'utf8');

/** The text from `start` up to (not including) the first `end` after it. */
function between(start: string, end: string): string {
  const from = src.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = src.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return src.slice(from, to);
}

describe('ParcelView signs with the connected wallet', () => {
  it('imports signWithStoredWallet from wallet-utils', () => {
    expect(src).toMatch(/import \{[^}]*\bsignWithStoredWallet\b[^}]*\} from '@\/lib\/wallet-utils';/);
  });

  it('has no direct wallet signing call left (UniSat, Xverse or the XverseProviders object)', () => {
    expect(src).not.toContain('unisat.signMessage');
    expect(src).not.toContain('BitcoinProvider.signMessage');
    expect(src).not.toContain('XverseProviders');
    expect(src).not.toMatch(/\.signMessage\(/);
    expect(src).not.toMatch(/unisat as \{/);
  });

  it('the Guardian panel gets signWithStoredWallet, not a UniSat-only or empty signer', () => {
    const panel = between('<GuardianConfigPanel', '/>}');
    expect(panel).toContain('walletSign={signWithStoredWallet}');
    expect(panel).not.toMatch(/walletSign=\{async/);
  });

  it('the transfer preparation gets signWithStoredWallet, not a UniSat-only or empty signer', () => {
    const modal = between('<TransferPrepModal', '/>}');
    expect(modal).toContain('walletSign={signWithStoredWallet}');
    expect(modal).not.toMatch(/walletSign=\{async/);
  });

  it('the delegation signer asks signWithStoredWallet and refuses an empty signature', () => {
    const fn = between('async function signWithWallet(', '\n}\n');
    expect(fn).toContain('await signWithStoredWallet(message)');
    expect(fn).toMatch(/if \(!signature\) throw new Error\(/);
    expect(fn).not.toContain('BitcoinProvider');
    expect(fn).not.toContain('LeatherProvider');
  });

  it('the delegation listing and the purchase both use that signer', () => {
    expect(between("action: 'delegation.list'", '});')).toContain('signMessage: signWithWallet,');
    expect(between("action: 'delegation.purchase'", '});')).toContain('signMessage: signWithWallet,');
  });

  it('the VPS link signs with signWithStoredWallet', () => {
    const fn = between('async function vpsSign(', '\n}\n');
    expect(fn).toContain('await signWithStoredWallet(message)');
    expect(fn).toContain("throw new Error('UniSat wallet not found')");
    expect(between('function VPSLinkModal(', 'const targetAddress')).toContain('signMessage: vpsSign,');
  });

  it('the agent link signs the challenge with signWithStoredWallet and stops before the request on an empty signature', () => {
    const flow = between('function AgentLinkModal(', "fetch('/api/v1/agents/register'");
    expect(flow).toContain('const signature = await signWithStoredWallet(challenge);');
    expect(flow).toMatch(/if \(!signature\) throw new Error\(/);
    expect(flow).not.toContain('unisat');
  });

  it('the parcel look save signs the bound message with signWithStoredWallet and refuses an empty signature', () => {
    const flow = between("purpose: 'parcel-customize'", '/customize`');
    expect(flow).toContain('const signature = await signWithStoredWallet(message);');
    expect(flow).toMatch(/if \(!signature\) \{\s*throw new Error\(/);
    expect(flow).not.toContain('unisat');
    expect(flow).not.toContain('getStoredType');
  });
});
