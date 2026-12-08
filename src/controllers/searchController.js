import { prisma } from '../config/db.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { buildPhoneSearchVariants } from '../utils/phoneNormalizer.js';

/**
 * GET /api/v1/search?q=...
 * Role-based global search across jobs, leads, clients, quotes, and postcodes
 */
export const globalSearch = async (req, res, next) => {
  try {
    const q = (req.query.q || '').trim();
    const user = req.user;

    if (!q || q.length < 2) {
      return ApiResponse.success(res, {
        results: { jobs: [], leads: [], clients: [], quotes: [] },
        total: 0,
        query: q,
      });
    }

    if (user.role === 'ADMIN') {
      const hasPhoneDigits = q.replace(/\D+/g, '').length >= 3;
      const phoneVariants = hasPhoneDigits ? buildPhoneSearchVariants(q) : [];

      const [jobs, leads, users, quotes, rawProperties, contacts] = await Promise.all([
        prisma.job.findMany({
          where: {
            OR: [
              { reference: { contains: q } },
              { propertyAddress: { contains: q } },
              { postcode: { contains: q } },
              { clientName: { contains: q } },
              { clientEmail: { contains: q } },
              { serviceType: { contains: q } },
              ...phoneVariants.map((p) => ({ clientPhone: { contains: p } })),
            ],
          },
          select: {
            id: true,
            leadId: true,
            reference: true,
            propertyAddress: true,
            postcode: true,
            clientName: true,
            clientEmail: true,
            contactId: true,
            serviceType: true,
            stage: true,
          },
          take: 6,
        }),
        prisma.lead.findMany({
          where: {
            OR: [
              { reference: { contains: q } },
              { clientName: { contains: q } },
              { clientEmail: { contains: q } },
              { postcode: { contains: q } },
              { propertyAddress: { contains: q } },
              ...phoneVariants.map((p) => ({ clientPhone: { contains: p } })),
            ],
          },
          select: {
            id: true,
            reference: true,
            clientName: true,
            clientEmail: true,
            propertyAddress: true,
            postcode: true,
            serviceType: true,
            status: true,
            jobs: {
              select: { id: true },
              take: 1,
            },
          },
          take: 6,
        }),
        prisma.user.findMany({
          where: {
            OR: [
              { name: { contains: q } },
              { email: { contains: q } },
            ],
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
          take: 6,
        }),
        prisma.quote.findMany({
          where: {
            deletedAt: null,
            OR: [
              { reference: { contains: q } },
              { lead: { propertyAddress: { contains: q } } },
              { job: { propertyAddress: { contains: q } } },
            ],
          },
          select: {
            id: true,
            reference: true,
            leadId: true,
            jobId: true,
            totalAmount: true,
            status: true,
            lead: { select: { id: true, clientName: true, clientEmail: true, propertyAddress: true } },
            job: { select: { id: true, clientName: true, clientEmail: true, propertyAddress: true } },
          },
          take: 6,
        }),
        prisma.property.findMany({
          where: {
            OR: [
              { addressLine1: { contains: q } },
              { addressLine2: { contains: q } },
              { town: { contains: q } },
              { postcode: { contains: q } },
              { uprn: { contains: q } },
            ],
          },
          select: {
            id: true,
            addressLine1: true,
            town: true,
            postcode: true,
            jobs: {
              select: {
                id: true,
                leadId: true,
                reference: true,
                clientName: true,
                clientEmail: true,
                contactId: true,
              },
              take: 10,
            },
          },
          take: 6,
        }),
        prisma.contact.findMany({
          where: {
            OR: [
              { name: { contains: q } },
              { email: { contains: q } },
              { phone: { contains: q } },
              ...phoneVariants.map((p) => ({ phone: { contains: p } })),
            ],
          },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            primaryJobs: {
              select: { id: true, leadId: true, propertyAddress: true, clientEmail: true },
              take: 1,
            },
          },
          take: 6,
        }),
      ]);

      const normalizedQuotes = quotes.map((quote) => ({
        ...quote,
        totalAmount:
          quote.totalAmount !== null && quote.totalAmount !== undefined
            ? Number(quote.totalAmount)
            : 0,
      }));

      const properties = rawProperties.map((p) => {
        const seen = new Set();
        const linkedCustomers = [];
        for (const j of p.jobs || []) {
          const email = (j.clientEmail || '').toLowerCase().trim();
          const key = email || (j.contactId ? `contact:${j.contactId}` : `job:${j.id}`);
          if (!email && !j.leadId && !j.id) continue;
          if (seen.has(key)) continue;
          seen.add(key);
          linkedCustomers.push({
            name: j.clientName || email || j.reference,
            email: j.clientEmail || '',
            jobId: j.id,
            leadId: j.leadId || null,
            contactId: j.contactId || null,
            jobRef: j.reference,
          });
        }
        return { ...p, linkedCustomers };
      });

      const total = jobs.length + leads.length + users.length + normalizedQuotes.length + properties.length + contacts.length;
      return ApiResponse.success(res, {
        results: { jobs, leads, clients: users, quotes: normalizedQuotes, properties, contacts },
        total,
        query: q,
      });
    } else if (user.role === 'SURVEYOR') {
      const jobs = await prisma.job.findMany({
        where: {
          surveyorId: user.id,
          OR: [
            { reference: { contains: q } },
            { propertyAddress: { contains: q } },
            { postcode: { contains: q } },
            { serviceType: { contains: q } },
          ],
        },
        select: {
          id: true,
          reference: true,
          propertyAddress: true,
          postcode: true,
          serviceType: true,
          stage: true,
        },
        take: 10,
      });

      return ApiResponse.success(res, {
        results: { jobs, leads: [], clients: [], quotes: [] },
        total: jobs.length,
        query: q,
      });
    } else {
      // CUSTOMER
      const jobs = await prisma.job.findMany({
        where: {
          clientId: user.id,
          OR: [
            { reference: { contains: q } },
            { propertyAddress: { contains: q } },
            { postcode: { contains: q } },
          ],
        },
        select: {
          id: true,
          reference: true,
          propertyAddress: true,
          postcode: true,
          serviceType: true,
          stage: true,
        },
        take: 10,
      });

      return ApiResponse.success(res, {
        results: { jobs, leads: [], clients: [], quotes: [] },
        total: jobs.length,
        query: q,
      });
    }
  } catch (error) {
    next(error);
  }
};
