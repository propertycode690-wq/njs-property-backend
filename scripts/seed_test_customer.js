import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/config/db.js';

async function main() {
  const email = 'test.customer@njspropertygroup-test.co.uk';
  const passwordHash = await bcrypt.hash('TestCustomer!2026', 10);

  // 1. Optional: hide old Bhopal / MP Nagar manual test records when --clean-demo is passed
  if (process.argv.includes('--clean-demo')) {
    const oldBhopalLeads = await prisma.lead.findMany({
      where: {
        OR: [
          { propertyAddress: { contains: 'Bhopal' } },
          { propertyAddress: { contains: 'MP Nagar' } },
        ],
      },
      select: { id: true },
    });
    if (oldBhopalLeads.length > 0) {
      const oldLeadIds = oldBhopalLeads.map((l) => l.id);
      await prisma.quote.updateMany({
        where: { leadId: { in: oldLeadIds }, deletedAt: null },
        data: { deletedAt: new Date() },
      });
    }
  }

  // 2. Upsert clean UK test customer
  const customer = await prisma.user.upsert({
    where: { email },
    update: {
      name: 'Oliver Bennett',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      phone: '07700 900412',
    },
    create: {
      name: 'Oliver Bennett',
      email,
      password: passwordHash,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      phone: '07700 900412',
    },
  });

  // 3. Create Lead, Job, and SENT Quote through normal DB models
  const refSuffix = Date.now().toString().slice(-6);
  const lead = await prisma.lead.create({
    data: {
      reference: `NJS-2026-${refSuffix}`,
      clientName: customer.name,
      clientEmail: customer.email,
      clientPhone: customer.phone,
      propertyAddress: '14 Victoria Road, Farnborough',
      postcode: 'GU14 7AA',
      serviceType: 'RICS Level 2 Home Survey (Homebuyer)',
      estimatedValue: 425000,
      source: 'WEBSITE',
      status: 'QUOTE_SENT',
    },
  });

  const job = await prisma.job.create({
    data: {
      reference: `JOB-2026-${refSuffix}`,
      clientName: customer.name,
      clientEmail: customer.email,
      clientPhone: customer.phone,
      clientId: customer.id,
      propertyAddress: '14 Victoria Road, Farnborough',
      postcode: 'GU14 7AA',
      serviceType: 'RICS Level 2 Home Survey (Homebuyer)',
      stage: 'QUOTE_ISSUED',
      leadId: lead.id,
    },
  });

  const quote = await prisma.quote.create({
    data: {
      reference: `QTE-2026-${refSuffix}`,
      leadId: lead.id,
      jobId: job.id,
      baseFee: 550.0,
      vatRate: 20.0,
      vatAmount: 110.0,
      totalAmount: 660.0,
      status: 'SENT',
      validUntil: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      inclusions: JSON.stringify({
        surveyType: 'RICS Level 2 Home Survey (Homebuyer)',
        propertyAddress: '14 Victoria Road, Farnborough',
        postcode: 'GU14 7AA',
      }),
    },
  });

  console.log(
    JSON.stringify(
      {
        customerId: customer.id,
        email: customer.email,
        leadId: lead.id,
        jobId: job.id,
        quoteId: quote.id,
        quoteReference: quote.reference,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
