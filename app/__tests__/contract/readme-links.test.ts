/**
 * @jest-environment node
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';

const README_PATH = resolve(__dirname, '../../../README.md');
const REPO_ROOT = dirname(README_PATH);

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const kept: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const open = line.match(/^\s*(`{3,}|~{3,})/);
      const fence = open?.[1];
      if (fence) {
        fenceChar = fence.charAt(0);
        fenceLen = fence.length;
        continue;
      }
      kept.push(line);
    } else {
      const close = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }

  return kept.join('\n');
}

function parseMarkdownTarget(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>');
    if (end > 1) {
      return trimmed.slice(1, end).trim();
    }
  }
  const spaceIdx = trimmed.search(/\s/);
  return spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
}

function isRelativeTarget(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return false;
  if (trimmed.startsWith('//')) return false;
  if (/^(?:https?:|mailto:|tel:|data:|javascript:)/i.test(trimmed)) {
    return false;
  }
  return true;
}

function stripAnchorAndQuery(target: string): string {
  let clean = target.trim();
  const hashIdx = clean.indexOf('#');
  if (hashIdx !== -1) clean = clean.slice(0, hashIdx);
  const queryIdx = clean.indexOf('?');
  if (queryIdx !== -1) clean = clean.slice(0, queryIdx);
  return clean;
}

function extractTargets(markdown: string): string[] {
  const text = stripFencedCodeBlocks(markdown);
  const targets: string[] = [];

  // 1. Markdown images: ![alt](src). Extracted and removed first so linked
  //    badges [![alt](img)](href) still expose their outer link target below.
  const mdImageRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
  let imageMatch = mdImageRegex.exec(text);
  while (imageMatch !== null) {
    const raw = imageMatch[1];
    if (raw) {
      const target = parseMarkdownTarget(raw);
      if (target) targets.push(target);
    }
    imageMatch = mdImageRegex.exec(text);
  }
  const withoutMdImages = text.replace(/!\[[^\]]*\]\(([^)]+)\)/g, '');

  // 2. Markdown inline links: [label](href)
  const mdLinkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
  let linkMatch = mdLinkRegex.exec(withoutMdImages);
  while (linkMatch !== null) {
    const raw = linkMatch[1];
    if (raw) {
      const target = parseMarkdownTarget(raw);
      if (target) targets.push(target);
    }
    linkMatch = mdLinkRegex.exec(withoutMdImages);
  }

  // 3. Markdown reference-style link definitions: [id]: href
  const refDefRegex = /^\s*\[[^\]]+\]:\s*(\S+)/gm;
  let refMatch = refDefRegex.exec(text);
  while (refMatch !== null) {
    const raw = refMatch[1];
    if (raw) {
      const target = parseMarkdownTarget(raw);
      if (target) targets.push(target);
    }
    refMatch = refDefRegex.exec(text);
  }

  // 4. HTML <img src="..."> and <a href="...">
  const htmlPatterns = [
    /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/gi,
    /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/gi,
  ];
  for (const pattern of htmlPatterns) {
    let htmlMatch = pattern.exec(text);
    while (htmlMatch !== null) {
      const raw = htmlMatch[1] ?? htmlMatch[2] ?? htmlMatch[3];
      if (raw) targets.push(raw.trim());
      htmlMatch = pattern.exec(text);
    }
  }

  return targets;
}

describe('README.md relative links and images', () => {
  const readme = readFileSync(README_PATH, 'utf8');
  const relativePaths = extractTargets(readme)
    .filter(isRelativeTarget)
    .map(stripAnchorAndQuery)
    .filter((target) => target.length > 0);

  it('resolves every relative markdown link and image source on disk', () => {
    expect(relativePaths.length).toBeGreaterThan(0);

    const missing = Array.from(new Set(relativePaths)).filter((relPath) => {
      const normalized = relPath.startsWith('/') ? relPath.slice(1) : relPath;
      return !existsSync(resolve(REPO_ROOT, normalized));
    });

    expect(missing).toEqual([]);
  });

  it('contains no relative link ending in .html', () => {
    const htmlLinks = Array.from(new Set(relativePaths)).filter((relPath) =>
      /\.html$/i.test(relPath),
    );

    expect(htmlLinks).toEqual([]);
  });
});
