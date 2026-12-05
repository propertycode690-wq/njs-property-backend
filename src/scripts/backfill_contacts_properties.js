import 'dotenv/config';
import { pathToFileURL } from 'url';
import { prisma } from '../config/db.js';

const normalizeEmail = (e) => (e ? String(e).trim().toLowerCase() : '');
const normalizeAddr = (a) => (a ? String(a).trim().toLowerCase().replace(/\s+/g, ' ') : '');
const normalizePostcode = (p) => (p ? String(p).trim().toUpperCase().replace(/\s+/g, ' ') : '');

/**
 * Idempotent backfill of Contact and Property records from existing Jobs.
 * Never creates User logins.
 */
export async function runContactsPropertiesBackfill({ dryRun = true } = {}) {
  const jobs = await prisma.job.findMany({
    orderBy: { id: 'asc' },
    select: {
      id: true,
      clientName: true,
      clientEmail: true,
      clientPhone: true,
      propertyAddress: true,
      postcode: true,
      contactId: true,
      propertyId: true,
    },
  });

  const existingContacts = await prisma.contact.findMany();
  const contactByEmail = new Map();
  for (const c of existingContacts) {
    const em = normalizeEmail(c.email);
    if (em) contactByEmail.set(em, c);
  }

  const existingProperties = await prisma.property.findMany();
  const propByKey = new Map();
  for (const p of existingProperties) {
    const key = `${normalizePostcode(p.postcode)}::${normalizeAddr(p.addressLine1)}`;
    propByKey.set(key, p);
  }

  let contactsCreated = 0;
  let propertiesCreated = 0;
  let jobsLinked = 0;

  for (const job of jobs) {
    let contactId = job.contactId;
    let propertyId = job.propertyId;

    const emailKey = normalizeEmail(job.clientEmail);
    if (!contactId && emailKey) {
      let contact = contactByEmail.get(emailKey);
      if (!contact) {
        if (!dryRun) {
          contact = await prisma.contact.create({
            data: {
              name: job.clientName || 'Client',
              email: emailKey,
              phone: job.clientPhone || null,
              type: 'CLIENT',
            },
          });
        } else {
          contact = { id: -1, email: emailKey, phone: job.clientPhone || null };
        }
        contactByEmail.set(emailKey, contact);
        contactsCreated += 1;
      } else if (!contact.phone && job.clientPhone) {
        if (!dryRun && contact.id > 0) {
          await prisma.contact.update({
            where: { id: contact.id },
            data: { phone: job.clientPhone },
          });
        }
        contact.phone = job.clientPhone;
      }
      contactId = contact.id;
    }

    const pcKey = normalizePostcode(job.postcode);
    const addrKey = normalizeAddr(job.propertyAddress);
    if (!propertyId && pcKey && addrKey) {
      const propKey = `${pcKey}::${addrKey}`;
      let prop = propByKey.get(propKey);
      if (!prop) {
        if (!dryRun) {
          prop = await prisma.property.create({
            data: {
              addressLine1: job.propertyAddress,
              postcode: pcKey,
            },
          });
        } else {
          prop = { id: -1 };
        }
        propByKey.set(propKey, prop);
        propertiesCreated += 1;
      }
      propertyId = prop.id;
    }

    const needsLink =
      (contactId && contactId > 0 && job.contactId !== contactId) ||
      (propertyId && propertyId > 0 && job.propertyId !== propertyId);

    if (needsLink || (dryRun && (!job.contactId || !job.propertyId))) {
      jobsLinked += 1;
      if (!dryRun) {
        await prisma.job.update({
          where: { id: job.id },
          data: {
            ...(contactId && contactId > 0 ? { contactId } : {}),
            ...(propertyId && propertyId > 0 ? { propertyId } : {}),
          },
        });
      }
    }
  }

  return {
    dryRun,
    totalJobsScanned: jobs.length,
    contactsCreated,
    propertiesCreated,
    jobsLinked,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply');
  runContactsPropertiesBackfill({ dryRun: !apply })
    .then((summary) => {
      console.log('[P36 Backfill]', JSON.stringify(summary, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[P36 Backfill Error]', err);
      process.exit(1);
    });
}
