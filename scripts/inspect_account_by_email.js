import 'dotenv/config';
import { prisma } from '../src/config/db.js';

const emailArgIdx = process.argv.indexOf('--email');
const nameArgIdx = process.argv.indexOf('--name');
const rawEmail = emailArgIdx !== -1 ? process.argv[emailArgIdx + 1] : null;
const rawName = nameArgIdx !== -1 ? process.argv[nameArgIdx + 1] : null;

const email = rawEmail ? String(rawEmail).trim().toLowerCase() : '';
const nameQuery = rawName ? String(rawName).trim() : '';

if (!email && !nameQuery) {
  console.error('Usage: node scripts/inspect_account_by_email.js --email <email> | --name "<full name>"');
  process.exit(1);
}

async function main() {
  const [users, contacts, leads, jobs] = await Promise.all([
    prisma.user.findMany({
      where: email ? { email } : { name: { contains: nameQuery } },
      select: { id: true, name: true, email: true, role: true, status: true, phone: true },
    }),
    prisma.contact.findMany({
      where: email ? { email } : { name: { contains: nameQuery } },
      select: { id: true, name: true, email: true, phone: true, type: true, companyId: true },
    }),
    prisma.lead.findMany({
      where: email ? { clientEmail: email } : { clientName: { contains: nameQuery } },
      select: { id: true, reference: true, status: true, source: true, clientName: true, clientEmail: true, clientPhone: true, propertyAddress: true, lsdFee: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.job.findMany({
      where: email ? { clientEmail: email } : { clientName: { contains: nameQuery } },
      select: { id: true, reference: true, stage: true, leadId: true, contactId: true, propertyId: true, clientName: true, clientEmail: true, clientPhone: true, propertyAddress: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const leadIds = leads.map((l) => l.id);
  const jobIds = jobs.map((j) => j.id);
  const matchedEmails = [...new Set([
    ...(email ? [email] : []),
    ...users.map((u) => u.email).filter(Boolean),
    ...leads.map((l) => l.clientEmail).filter(Boolean),
    ...jobs.map((j) => j.clientEmail).filter(Boolean),
  ])];

  const [quotes, emailLogs, activityEvents] = await Promise.all([
    leadIds.length || jobIds.length
      ? prisma.quote.findMany({
          where: { OR: [...(leadIds.length ? [{ leadId: { in: leadIds } }] : []), ...(jobIds.length ? [{ jobId: { in: jobIds } }] : [])] },
          select: { id: true, reference: true, status: true, leadId: true, jobId: true, totalAmount: true, deletedAt: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
        })
      : Promise.resolve([]),
    leadIds.length || jobIds.length || matchedEmails.length
      ? prisma.emailLog.findMany({
          where: {
            OR: [
              ...(jobIds.length ? [{ jobId: { in: jobIds } }] : []),
              ...(leadIds.length ? [{ leadId: { in: leadIds } }] : []),
              ...(matchedEmails.length ? [{ recipientEmail: { in: matchedEmails } }] : []),
            ],
          },
          select: { id: true, templateKey: true, subject: true, status: true, provider: true, sentAt: true, jobId: true, leadId: true },
          orderBy: { sentAt: 'desc' },
          take: 25,
        })
      : Promise.resolve([]),
    leadIds.length || jobIds.length
      ? prisma.activityEvent.findMany({
          where: { OR: [...(jobIds.length ? [{ jobId: { in: jobIds } }] : []), ...(leadIds.length ? [{ leadId: { in: leadIds } }] : [])] },
          select: { id: true, type: true, title: true, summary: true, createdAt: true, jobId: true, leadId: true },
          orderBy: { createdAt: 'desc' },
          take: 25,
        })
      : Promise.resolve([]),
  ]);

  console.log(JSON.stringify({ query: { email, nameQuery }, users, contacts, leads, jobs, quotes, emailLogs, activityEvents }, null, 2));
}

main()
  .catch((err) => {
    console.error('Inspection failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
