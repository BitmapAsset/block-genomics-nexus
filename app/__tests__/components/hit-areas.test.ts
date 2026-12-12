/**
 * @jest-environment node
 */

/**
 * Touch targets a phone audit measured under 40 px (4 to 36 px): the parcel
 * stepper and the address button in the world's Properties panel, the wallet
 * links on /connect and the landing page's menu button. Source checks: these
 * controls live in very large components that are not rendered in jest.
 */
import fs from 'fs';
import path from 'path';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '../../src', p), 'utf8');

describe('small touch targets', () => {
  const view = read('components/nexus/ParcelView.tsx');

  it.each([
    ['Back', '‹'],
    ['Previous parcel', '‹'],
    ['Next parcel', '›'],
    ['Show Bitcoin address and QR code', '₿'],
  ])('the "%s" button has a name and a 40 px target', (label, glyph) => {
    const re = new RegExp(
      `aria-label="${label}"[^>]*min-h-\\[40px\\] min-w-\\[40px\\][^>]*>${glyph}</button>`,
    );
    expect(view).toMatch(re);
  });

  it('the parcel number field is 40 px tall and keeps its name', () => {
    expect(view).toMatch(/aria-label="Parcel number"\s+className=\{`-my-2 min-h-\[40px\] w-16/);
  });

  it('the ADDRESS label uses the same text colour as the other property labels', () => {
    expect(view).toContain('<span className="text-text-3">ADDRESS</span>');
    expect(view).not.toContain("<span style={{ color: '#64748b' }}>ADDRESS</span>");
  });

  it('the wallet links on /connect are 40 px tall', () => {
    const connect = read('app/(site)/connect/page.tsx');
    for (const name of ['Unisat', 'Xverse', 'Leather']) {
      expect(connect).toMatch(
        new RegExp(`className="inline-flex min-h-\\[40px\\] items-center px-1 [^"]*"\\s*>\\s*${name}`),
      );
    }
  });

  it('the landing menu button is 44 px square', () => {
    const header = read('components/landing/LandingHeader.tsx');
    expect(header).toMatch(/className="xl:hidden flex h-11 w-11 [^"]*"\s+aria-label="Toggle menu"/);
  });
});
