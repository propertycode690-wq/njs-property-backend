import crypto from 'node:crypto';
import { prisma } from '../config/db.js';

const FEED_TIMEOUT_MS = 4500;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

export const APPROVED_FEEDS = [
  {
    id: 'govuk-housing',
    sourceName: 'GOV.UK Housing',
    category: 'REGULATIONS',
    url: 'https://www.gov.uk/search/news-and-communications.atom?topics%5B%5D=housing-local-and-community',
  },
  {
    id: 'hm-land-registry',
    sourceName: 'HM Land Registry',
    category: 'MARKET',
    url: 'https://www.gov.uk/government/organisations/land-registry.atom',
  },
];

export function stripTagsAndSanitize(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/on\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeCommentaryBody(raw) {
  return String(raw || '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
}

export function truncateExcerpt(text, maxLen = 280) {
  const clean = stripTagsAndSanitize(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3).trim()}...`;
}

export function parseAtomOrRss(xmlText, feedMeta) {
  const xml = String(xmlText || '');
  const entries = [];
  const itemMatches = [
    ...xml.matchAll(/<entry[\s>]([\s\S]*?)<\/entry>/gi),
    ...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi),
  ];

  for (const match of itemMatches.slice(0, 10)) {
    const block = match[1];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const summaryMatch =
      block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) ||
      block.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
    const linkHrefMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const linkTextMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const dateMatch =
      block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) ||
      block.match(/<published[^>]*>([\s\S]*?)<\/published>/i) ||
      block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);

    const title = stripTagsAndSanitize(titleMatch?.[1] || '').slice(0, 250);
    const sourceUrl = (linkHrefMatch?.[1] || stripTagsAndSanitize(linkTextMatch?.[1] || '')).trim();
    if (!title || !sourceUrl || /^javascript:/i.test(sourceUrl)) continue;

    const rawExcerpt = summaryMatch?.[1] || title;
    const excerpt = truncateExcerpt(rawExcerpt, 280);
    const parsedDate = dateMatch?.[1] ? new Date(stripTagsAndSanitize(dateMatch[1])) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    const dedupeKey = crypto
      .createHash('sha256')
      .update(`${feedMeta.id}:${sourceUrl}`)
      .digest('hex')
      .slice(0, 48);

    entries.push({
      kind: 'FEED',
      category: feedMeta.category || 'MARKET',
      title,
      excerpt,
      sourceName: feedMeta.sourceName,
      sourceUrl: sourceUrl.slice(0, 500),
      dedupeKey,
      status: 'APPROVED',
      publishedAt,
    });
  }

  return entries;
}

async function defaultFetchText(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Feed HTTP ${res.status}`);
  return res.text();
}

export async function ingestApprovedFeeds(fetchTextOverride = null) {
  const fetcher = fetchTextOverride || defaultFetchText;
  let inserted = 0;
  let skipped = 0;
  const errors = [];

  for (const feed of APPROVED_FEEDS) {
    try {
      const xml = await fetcher(feed.url, feed);
      const items = parseAtomOrRss(xml, feed);

      for (const item of items) {
        const existing = await prisma.newsItem.findUnique({
          where: { dedupeKey: item.dedupeKey },
          select: { id: true },
        });
        if (existing) {
          skipped += 1;
          continue;
        }
        await prisma.newsItem.create({ data: item });
        inserted += 1;
      }
    } catch (err) {
      errors.push({ feed: feed.id, error: err?.message || 'Feed unavailable' });
    }
  }

  return { inserted, skipped, errors };
}

export async function listApprovedPulseItems({ category, limit = 20 } = {}) {
  const where = { status: 'APPROVED' };
  if (category && category !== 'ALL') {
    where.category = String(category).toUpperCase();
  }
  return prisma.newsItem.findMany({
    where,
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(Number(limit) || 20, 1), 50),
  });
}

export function slugifyTitle(title) {
  return String(title || 'njs-commentary')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
}

let schedulerTimer = null;
export function startPropertyPulseScheduler() {
  if (schedulerTimer || process.env.NODE_ENV === 'test') return;
  schedulerTimer = setInterval(() => {
    ingestApprovedFeeds().catch(() => {});
  }, SIX_HOURS_MS);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
}
