import { z } from 'zod';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { buildPhoneSearchVariants, normalizeUkPhoneForStorage } from '../utils/phoneNormalizer.js';

const contactSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(191),
  email: z.string().trim().email().max(191).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(64).nullable().optional(),
  type: z.enum(['CLIENT', 'AGENT', 'SOLICITOR', 'OTHER']).default('CLIENT'),
  companyId: z.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const propertySchema = z.object({
  addressLine1: z.string().trim().min(1, 'Address line 1 is required').max(191),
  addressLine2: z.string().trim().max(191).nullable().optional(),
  town: z.string().trim().max(191).nullable().optional(),
  postcode: z.string().trim().min(2, 'Postcode is required').max(16),
  uprn: z.string().trim().max(32).nullable().optional(),
});

const mergeSchema = z.object({
  keeperId: z.number().int().positive(),
  duplicateIds: z.array(z.number().int().positive()).min(1),
});

function getPagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

// ─── CONTACTS ───────────────────────────────────────────────────────────────

export const listContacts = async (req, res, next) => {
  try {
    const { search, type } = req.query;
    const { page, limit, skip } = getPagination(req.query);
    const where = {};
    if (type) where.type = String(type).toUpperCase();
    if (search) {
      const q = String(search).trim();
      const qCompact = q.replace(/[\s\-()]+/g, '');
      const hasDigits = /\d/.test(qCompact);
      const phoneVariants = hasDigits ? buildPhoneSearchVariants(q) : [];
      const orClauses = [
        { name: { contains: q } },
        { email: { contains: q } },
        { phone: { contains: q } },
        { primaryJobs: { some: { clientPhone: { contains: q } } } },
      ];
      if (hasDigits) {
        for (const variant of phoneVariants) {
          if (variant === q) continue;
          orClauses.push({ phone: { contains: variant } });
          orClauses.push({ primaryJobs: { some: { clientPhone: { contains: variant } } } });
        }
        const leadPhoneOr = phoneVariants.map((variant) => ({ clientPhone: { contains: variant } }));
        const matchingLeads = await prisma.lead.findMany({
          where: {
            OR: leadPhoneOr.length > 0 ? leadPhoneOr : [{ clientPhone: { contains: q } }],
          },
          select: { clientEmail: true },
          take: 50,
        });
        const leadEmails = matchingLeads.map((l) => l.clientEmail).filter(Boolean);
        if (leadEmails.length > 0) {
          orClauses.push({ email: { in: leadEmails } });
        }
      }
      where.OR = orClauses;
    }

    const [rawItems, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        include: {
          company: { select: { id: true, name: true, type: true } },
          primaryJobs: {
            where: { clientPhone: { not: null }, NOT: { clientPhone: '' } },
            select: { clientPhone: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          agentJobs: {
            where: { clientPhone: { not: null }, NOT: { clientPhone: '' } },
            select: { clientPhone: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          _count: { select: { primaryJobs: true, agentJobs: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.contact.count({ where }),
    ]);

    const emailsNeedingPhone = rawItems
      .filter((c) => !c.phone && !c.primaryJobs?.[0]?.clientPhone && !c.agentJobs?.[0]?.clientPhone && c.email)
      .map((c) => c.email);
    const leadPhoneByEmail = new Map();
    const userPhoneByEmail = new Map();
    if (emailsNeedingPhone.length > 0) {
      const [leads, users] = await Promise.all([
        prisma.lead.findMany({
          where: {
            clientEmail: { in: emailsNeedingPhone },
            clientPhone: { not: null },
            NOT: { clientPhone: '' },
          },
          select: { clientEmail: true, clientPhone: true },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.user.findMany({
          where: {
            email: { in: emailsNeedingPhone },
            phone: { not: null },
            NOT: { phone: '' },
          },
          select: { email: true, phone: true },
        }),
      ]);
      for (const l of leads) {
        const key = String(l.clientEmail || '').toLowerCase();
        if (key && l.clientPhone && !leadPhoneByEmail.has(key)) {
          leadPhoneByEmail.set(key, l.clientPhone);
        }
      }
      for (const u of users) {
        const key = String(u.email || '').toLowerCase();
        if (key && u.phone && !userPhoneByEmail.has(key)) {
          userPhoneByEmail.set(key, u.phone);
        }
      }
    }

    const items = rawItems.map(({ primaryJobs, agentJobs, ...rest }) => {
      const emailKey = rest.email ? String(rest.email).toLowerCase() : '';
      return {
        ...rest,
        phone:
          (rest.phone && String(rest.phone).trim()) ||
          primaryJobs?.[0]?.clientPhone ||
          agentJobs?.[0]?.clientPhone ||
          (emailKey ? leadPhoneByEmail.get(emailKey) || userPhoneByEmail.get(emailKey) || null : null),
      };
    });

    return ApiResponse.success(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

export const getContactById = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid contact ID');

    const contact = await prisma.contact.findUnique({
      where: { id },
      include: {
        company: true,
        primaryJobs: {
          include: {
            property: true,
            quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
          },
          orderBy: { createdAt: 'desc' },
        },
        agentJobs: {
          include: { property: true },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!contact) throw ApiError.notFound('Contact not found');

    let resolvedPhone = contact.phone || contact.primaryJobs?.find((j) => j.clientPhone)?.clientPhone || null;
    if (!resolvedPhone && contact.email) {
      const lead = await prisma.lead.findFirst({
        where: { clientEmail: contact.email, clientPhone: { not: null } },
        select: { clientPhone: true },
        orderBy: { createdAt: 'desc' },
      });
      if (lead?.clientPhone) resolvedPhone = lead.clientPhone;
    }

    return ApiResponse.success(res, { contact: { ...contact, phone: resolvedPhone } });
  } catch (err) {
    return next(err);
  }
};

export const createContact = async (req, res, next) => {
  try {
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));

    const cleanEmail = parsed.data.email ? parsed.data.email.toLowerCase().trim() : null;
    if (cleanEmail) {
      const existing = await prisma.contact.findFirst({ where: { email: cleanEmail }, select: { id: true } });
      if (existing) {
        throw ApiError.conflict('A contact with this email already exists.');
      }
    }

    const data = {
      ...parsed.data,
      email: cleanEmail,
      phone: parsed.data.phone ? normalizeUkPhoneForStorage(parsed.data.phone) || parsed.data.phone.trim() : null,
    };
    const contact = await prisma.contact.create({ data });
    return ApiResponse.created(res, { contact }, 'Contact created');
  } catch (err) {
    return next(err);
  }
};

export const updateContact = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid contact ID');
    const parsed = contactSchema.partial().safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));

    const data = { ...parsed.data };
    if (data.email !== undefined) data.email = data.email ? data.email.toLowerCase().trim() : null;
    if (data.phone !== undefined) {
      data.phone = data.phone ? normalizeUkPhoneForStorage(data.phone) || data.phone.trim() : null;
    }

    const contact = await prisma.contact.update({ where: { id }, data });
    return ApiResponse.success(res, { contact }, 'Contact updated');
  } catch (err) {
    return next(err);
  }
};

export const mergeContacts = async (req, res, next) => {
  try {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest('keeperId and duplicateIds are required');
    const { keeperId, duplicateIds } = parsed.data;
    const dupIds = duplicateIds.filter((d) => d !== keeperId);
    if (dupIds.length === 0) throw ApiError.badRequest('No duplicate IDs distinct from keeperId');

    const keeper = await prisma.contact.findUnique({ where: { id: keeperId } });
    if (!keeper) throw ApiError.notFound('Keeper contact not found');

    await prisma.$transaction(async (tx) => {
      const duplicates = await tx.contact.findMany({ where: { id: { in: dupIds } } });
      const keeperUpdates = {};
      for (const dup of duplicates) {
        if (!keeper.phone && !keeperUpdates.phone && dup.phone) {
          keeperUpdates.phone = normalizeUkPhoneForStorage(dup.phone) || dup.phone;
        }
        if (!keeper.email && !keeperUpdates.email && dup.email) {
          keeperUpdates.email = dup.email.toLowerCase().trim();
        }
        if (!keeper.companyId && !keeperUpdates.companyId && dup.companyId) {
          keeperUpdates.companyId = dup.companyId;
        }
        if (!keeper.notes && !keeperUpdates.notes && dup.notes) {
          keeperUpdates.notes = dup.notes;
        }
      }
      if (Object.keys(keeperUpdates).length > 0) {
        await tx.contact.update({ where: { id: keeperId }, data: keeperUpdates });
      }
      await tx.job.updateMany({ where: { contactId: { in: dupIds } }, data: { contactId: keeperId } });
      await tx.job.updateMany({ where: { agentContactId: { in: dupIds } }, data: { agentContactId: keeperId } });
      await tx.contact.deleteMany({ where: { id: { in: dupIds } } });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'CONTACTS_MERGED',
          details: `${req.user.email} merged contacts [${dupIds.join(', ')}] into keeper #${keeperId} (${keeper.name})`,
        },
      });
    });

    return ApiResponse.success(res, { keeperId, mergedCount: dupIds.length }, 'Contacts merged');
  } catch (err) {
    return next(err);
  }
};

// ─── PROPERTIES ─────────────────────────────────────────────────────────────

export const listProperties = async (req, res, next) => {
  try {
    const { search } = req.query;
    const { page, limit, skip } = getPagination(req.query);
    const where = {};
    if (search) {
      const q = String(search).trim();
      where.OR = [
        { addressLine1: { contains: q } },
        { town: { contains: q } },
        { postcode: { contains: q } },
        { uprn: { contains: q } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.property.findMany({
        where,
        include: {
          _count: { select: { jobs: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.property.count({ where }),
    ]);

    return ApiResponse.success(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

export const getPropertyById = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid property ID');

    const property = await prisma.property.findUnique({
      where: { id },
      include: {
        jobs: {
          include: {
            contact: true,
            quotes: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!property) throw ApiError.notFound('Property not found');
    return ApiResponse.success(res, { property });
  } catch (err) {
    return next(err);
  }
};

export const createProperty = async (req, res, next) => {
  try {
    const parsed = propertySchema.safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));

    const property = await prisma.property.create({
      data: {
        ...parsed.data,
        postcode: parsed.data.postcode.toUpperCase(),
      },
    });
    return ApiResponse.created(res, { property }, 'Property created');
  } catch (err) {
    return next(err);
  }
};

export const updateProperty = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid property ID');
    const parsed = propertySchema.partial().safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest(parsed.error.issues.map((i) => i.message).join('; '));

    const data = { ...parsed.data };
    if (data.postcode) data.postcode = data.postcode.toUpperCase();

    const property = await prisma.property.update({ where: { id }, data });
    return ApiResponse.success(res, { property }, 'Property updated');
  } catch (err) {
    return next(err);
  }
};

export const mergeProperties = async (req, res, next) => {
  try {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest('keeperId and duplicateIds are required');
    const { keeperId, duplicateIds } = parsed.data;
    const dupIds = duplicateIds.filter((d) => d !== keeperId);
    if (dupIds.length === 0) throw ApiError.badRequest('No duplicate IDs distinct from keeperId');

    const keeper = await prisma.property.findUnique({ where: { id: keeperId } });
    if (!keeper) throw ApiError.notFound('Keeper property not found');

    await prisma.$transaction(async (tx) => {
      await tx.job.updateMany({ where: { propertyId: { in: dupIds } }, data: { propertyId: keeperId } });
      await tx.property.deleteMany({ where: { id: { in: dupIds } } });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'PROPERTIES_MERGED',
          details: `${req.user.email} merged properties [${dupIds.join(', ')}] into keeper #${keeperId} (${keeper.addressLine1}, ${keeper.postcode})`,
        },
      });
    });

    return ApiResponse.success(res, { keeperId, mergedCount: dupIds.length }, 'Properties merged');
  } catch (err) {
    return next(err);
  }
};

// ─── COMPANIES DETAIL & MERGE (extends existing /companies) ─────────────────

export const getCompanyById = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) throw ApiError.badRequest('Invalid company ID');

    const company = await prisma.company.findUnique({
      where: { id },
      include: {
        contacts: { orderBy: { name: 'asc' } },
        jobs: { orderBy: { createdAt: 'desc' } },
        agentJobs: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!company) throw ApiError.notFound('Company not found');
    return ApiResponse.success(res, { company });
  } catch (err) {
    return next(err);
  }
};

export const mergeCompanies = async (req, res, next) => {
  try {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) throw ApiError.badRequest('keeperId and duplicateIds are required');
    const { keeperId, duplicateIds } = parsed.data;
    const dupIds = duplicateIds.filter((d) => d !== keeperId);
    if (dupIds.length === 0) throw ApiError.badRequest('No duplicate IDs distinct from keeperId');

    const keeper = await prisma.company.findUnique({ where: { id: keeperId } });
    if (!keeper) throw ApiError.notFound('Keeper company not found');

    await prisma.$transaction(async (tx) => {
      await tx.job.updateMany({ where: { companyId: { in: dupIds } }, data: { companyId: keeperId } });
      await tx.job.updateMany({ where: { agentCompanyId: { in: dupIds } }, data: { agentCompanyId: keeperId } });
      await tx.lead.updateMany({ where: { companyId: { in: dupIds } }, data: { companyId: keeperId } });
      await tx.contact.updateMany({ where: { companyId: { in: dupIds } }, data: { companyId: keeperId } });
      await tx.company.deleteMany({ where: { id: { in: dupIds } } });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'COMPANIES_MERGED',
          details: `${req.user.email} merged companies [${dupIds.join(', ')}] into keeper #${keeperId} (${keeper.name})`,
        },
      });
    });

    return ApiResponse.success(res, { keeperId, mergedCount: dupIds.length }, 'Companies merged');
  } catch (err) {
    return next(err);
  }
};
