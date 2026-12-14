/**
 * Mobile wallet browser helpers for /connect.
 *
 * Phone browsers (Safari, Chrome) do not inject Bitcoin wallet extensions;
 * users must open the page inside a wallet app's in-app browser.
 */

const MOBILE_UA_RE = /Android|iPhone|iPad|iPod/i;

/**
 * Returns true when `userAgent` identifies a phone or tablet browser
 * (Android, iPhone, iPad, or iPod).
 */
export function isMobileBrowser(userAgent: string): boolean {
  if (!userAgent) return false;
  return MOBILE_UA_RE.test(userAgent);
}

/**
 * Xverse's documented universal link that opens `pageUrl` inside the Xverse
 * mobile app's in-app browser.
 */
export function xverseBrowserLink(pageUrl: string): string {
  return `https://connect.xverse.app/browser?url=${encodeURIComponent(pageUrl)}`;
}
