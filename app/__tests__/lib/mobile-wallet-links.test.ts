import { isMobileBrowser, xverseBrowserLink } from '@/lib/mobile-wallet-links';

describe('isMobileBrowser', () => {
  it.each([
    [
      'Android Chrome',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    ],
    [
      'iPhone Safari',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ],
    [
      'iPad Safari',
      'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ],
    [
      'iPod Touch',
      'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
    ],
  ])('returns true for %s', (_label, ua) => {
    expect(isMobileBrowser(ua)).toBe(true);
  });

  it('returns false for desktop Chrome', () => {
    const desktopChrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    expect(isMobileBrowser(desktopChrome)).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isMobileBrowser('')).toBe(false);
  });
});

describe('xverseBrowserLink', () => {
  it('encodes a URL with a query string into the Xverse universal browser link', () => {
    const url = 'https://blockgenomics.io/connect?ref=home&block=840000';
    expect(xverseBrowserLink(url)).toBe(
      'https://connect.xverse.app/browser?url=https%3A%2F%2Fblockgenomics.io%2Fconnect%3Fref%3Dhome%26block%3D840000',
    );
  });

  it('encodes a plain URL', () => {
    expect(xverseBrowserLink('https://blockgenomics.io/connect')).toBe(
      'https://connect.xverse.app/browser?url=https%3A%2F%2Fblockgenomics.io%2Fconnect',
    );
  });
});
