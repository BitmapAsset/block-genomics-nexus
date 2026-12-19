/**
 * Contract guard: the files agents fetch first agree with the code.
 *
 * llms.txt said "Four ways to authenticate" while the API also issued a
 * `bg_vfy_` session token, listed three packages while the repository has
 * four, and said the stdio MCP server has 41 tools while it lists only the
 * read tools until it is configured. Tool counts are guarded in
 * tool-count-drift.test.ts and the OpenAPI version and path count in
 * openapi-route-drift.test.ts; this suite covers the rest of the first screen.
 */

import fs from 'fs';
import path from 'path';
import { buildToolCatalog } from '@/lib/mcp/catalog';

const APP = path.join(__dirname, '../..');
const REPO = path.join(APP, '..');
const read = (rel: string) => fs.readFileSync(path.join(APP, rel), 'utf8');

const LLMS = read('public/llms.txt');
const LLMS_FULL = read('public/llms-full.txt');
const AI_PLUGIN = read('public/.well-known/ai-plugin.json');

const WORDS: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7 };

/** The text from a heading to the next heading of the same level. */
function section(text: string, heading: RegExp): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => heading.test(l));
  expect(start).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

/** A credential prefix as its own module declares it. */
function prefixIn(rel: string): string {
  const match = /PREFIX = '(bg_[a-z]+_)'/.exec(fs.readFileSync(path.join(APP, rel), 'utf8'));
  if (!match) throw new Error(`${rel} no longer declares a bg_*_ token prefix`);
  return match[1];
}

const PREFIXES = [
  prefixIn('src/lib/sandbox-tier.ts'),
  prefixIn('src/lib/verified-sessions.ts'),
  prefixIn('src/lib/agent-tokens.ts'),
];

describe('ways to authenticate', () => {
  const short = section(LLMS, /^## \w+ ways to authenticate/i);
  const full = section(LLMS_FULL, /^## \d+\. Authentication, \w+ levels/);
  const stated = (heading: RegExp, text: string) => WORDS[heading.exec(text)![1].toLowerCase()];

  it('llms.txt lists as many ways as its heading counts', () => {
    const items = short.split('\n').filter((l) => /^\d+\. /.test(l));
    expect(items).toHaveLength(stated(/^## (\w+) ways/i, short));
  });

  it('llms-full.txt has one table row per level it counts, and the same count', () => {
    const rows = full.split('\n').filter((l) => l.startsWith('|')).slice(2);
    const count = stated(/Authentication, (\w+) levels/, full);
    expect(rows).toHaveLength(count);
    expect(count).toBe(stated(/^## (\w+) ways/i, short));
  });

  it.each(PREFIXES)('both files name the %s credential the code issues', (prefix) => {
    expect(short).toContain(prefix);
    expect(full).toContain(prefix);
  });
});

describe('the stdio MCP server before it is configured', () => {
  const { publicTools } = buildToolCatalog(async () => '');

  it.each([
    ['public/llms.txt', LLMS],
    ['public/llms-full.txt', LLMS_FULL],
  ])('%s gives the real number of read tools', (_rel, text) => {
    const counts = [...text.matchAll(/\bthe (\d+) read tools\b/g)].map((m) => Number(m[1]));
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.filter((n) => n !== publicTools.length)).toEqual([]);
  });
});

describe('packages', () => {
  const PACKAGES = ['sdk/agent-connect', 'packages/bg-mcp', 'cli', 'packages/bitmap-resolver'].map((dir) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, dir, 'package.json'), 'utf8'));
    return { dir, name: pkg.name as string, private: pkg.private === true };
  });

  it.each(PACKAGES)('$name is listed in llms.txt and llms-full.txt', ({ name }) => {
    // As a whole word: `block-genomics` must not be satisfied by `block-genomics-mcp`.
    const word = new RegExp(`(?<![\\w-])${name.replace(/[-]/g, '\\-')}(?![\\w-])`);
    expect(LLMS).toMatch(word);
    expect(LLMS_FULL).toMatch(word);
  });

  it.each(PACKAGES)('$name is only offered from npm if it is published', ({ name, private: isPrivate }) => {
    const npmUrl = `https://www.npmjs.com/package/${name}`;
    for (const text of [LLMS, LLMS_FULL]) {
      if (isPrivate) {
        expect(text).not.toContain(npmUrl);
        expect(text).not.toContain(`npm i ${name}`);
      }
    }
    if (!isPrivate) expect(LLMS).toContain(npmUrl);
  });
});

describe('links into the source repository', () => {
  const REPO_URL = /https:\/\/github\.com\/BitmapAsset\/block-genomics-nexus\/(?:blob|tree)\/main\/([^\s)"'<>`]+)/g;

  it.each([
    ['public/llms.txt', LLMS],
    ['public/llms-full.txt', LLMS_FULL],
    ['public/.well-known/ai-plugin.json', AI_PLUGIN],
  ])('every repository link in %s points at a file or folder that exists', (_rel, text) => {
    const missing = [...text.matchAll(REPO_URL)].map((m) => m[1]).filter((p) => !fs.existsSync(path.join(REPO, p)));
    expect(missing).toEqual([]);
  });

  it('the plugin manifest names the licensing file as its legal page', () => {
    const { legal_info_url } = JSON.parse(AI_PLUGIN) as { legal_info_url: string };
    expect(legal_info_url).toMatch(/\/blob\/main\/LICENSING\.md$/);
  });
});
