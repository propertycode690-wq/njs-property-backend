import crypto from 'node:crypto';
import { prisma } from '../config/db.js';
import {
  listApprovedPulseItems,
  ingestApprovedFeeds,
  sanitizeCommentaryBody,
  truncateExcerpt,
  stripTagsAndSanitize,
  slugifyTitle,
} from '../services/propertyPulseService.js';

export const getPublicPropertyPulse = async (req, res, next) => {
  try {
    const items = await listApprovedPulseItems({
      category: req.query?.category,
      limit: req.query?.limit,
    });
    return res.status(200).json({ success: true, data: items });
  } catch (err) {
    return next(err);
  }
};

export const getPublicPropertyPulseBySlug = async (req, res, next) => {
  try {
    const slug = String(req.params.slug || '').trim();
    if (!slug) {
      return res.status(400).json({ success: false, message: 'Article slug is required.' });
    }
    const item = await prisma.newsItem.findFirst({
      where: { slug, status: 'APPROVED' },
    });
    if (!item) {
      return res.status(404).json({ success: false, message: 'Property Pulse article not found.' });
    }
    return res.status(200).json({ success: true, data: item });
  } catch (err) {
    return next(err);
  }
};

export const adminListPropertyPulse = async (_req, res, next) => {
  try {
    const items = await prisma.newsItem.findMany({
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return res.status(200).json({ success: true, data: items });
  } catch (err) {
    return next(err);
  }
};

export const adminUpdatePulseStatus = async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').toUpperCase();
    if (!['APPROVED', 'HIDDEN', 'PENDING'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status. Use APPROVED, HIDDEN, or PENDING.' });
    }
    const updated = await prisma.newsItem.update({
      where: { id },
      data: { status },
    });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return next(err);
  }
};

export const adminCreateCommentary = async (req, res, next) => {
  try {
    const title = stripTagsAndSanitize(req.body?.title || '');
    const rawBody = String(req.body?.body || '');
    const body = sanitizeCommentaryBody(rawBody);
    const author = stripTagsAndSanitize(req.body?.author || req.user?.name || 'NJS Property Group');
    const category = String(req.body?.category || 'ADVICE').toUpperCase();
    const publishedAt = req.body?.publishedAt ? new Date(req.body.publishedAt) : new Date();

    if (!title || !body) {
      return res.status(400).json({ success: false, message: 'Title and body are required.' });
    }

    const baseSlug = slugifyTitle(title);
    const suffix = crypto.randomBytes(3).toString('hex');
    const slug = `${baseSlug}-${suffix}`;
    const dedupeKey = `njs-commentary-${slug}`;

    const created = await prisma.newsItem.create({
      data: {
        slug,
        kind: 'NJS_COMMENTARY',
        category,
        title: title.slice(0, 250),
        excerpt: truncateExcerpt(body, 280),
        body,
        author: author.slice(0, 120),
        sourceName: 'NJS Property Group Commentary',
        sourceUrl: `/property-pulse/${slug}`,
        dedupeKey,
        status: 'APPROVED',
        publishedAt: Number.isNaN(publishedAt.getTime()) ? new Date() : publishedAt,
      },
    });

    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return next(err);
  }
};

export const adminTriggerIngest = async (_req, res, next) => {
  try {
    const result = await ingestApprovedFeeds();
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
};
