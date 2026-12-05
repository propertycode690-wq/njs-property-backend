import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.resolve(__dirname, '../data/rate_cards.csv');

async function seedRateCardsFromCsv() {
  if (!fs.existsSync(CSV_PATH)) {
    console.log(`[seed_rate_cards] No CSV found at ${CSV_PATH}. Leaving rate_cards empty (configure via Admin Settings or provide backend/data/rate_cards.csv).`);
    return;
  }

  const raw = fs.readFileSync(CSV_PATH, 'utf8').trim();
  if (!raw) {
    console.log('[seed_rate_cards] CSV file is empty. Nothing seeded.');
    return;
  }

  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const headers = lines[0].split(',').map((h) => h.trim());
  let count = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const row = Object.fromEntries(headers.map((h, idx) => [h, cols[idx] ?? '']));
    if (!row.service || !row.baseFee) continue;

    await prisma.rateCard.create({
      data: {
        service: row.service,
        propertyType: row.propertyType || 'all',
        bedroomsMin: parseInt(row.bedroomsMin || '1', 10) || 1,
        bedroomsMax: parseInt(row.bedroomsMax || '10', 10) || 10,
        valueBandMin: row.valueBandMin ? new Prisma.Decimal(row.valueBandMin) : null,
        valueBandMax: row.valueBandMax ? new Prisma.Decimal(row.valueBandMax) : null,
        ageBand: row.ageBand || 'all',
        baseFee: new Prisma.Decimal(row.baseFee),
        inclusions: row.inclusions || null,
        active: row.active !== 'false',
        validFrom: row.validFrom ? new Date(row.validFrom) : new Date(),
        validTo: row.validTo ? new Date(row.validTo) : null,
      },
    });
    count++;
  }

  console.log(`[seed_rate_cards] Seeded ${count} rate card rows from ${CSV_PATH}.`);
}

seedRateCardsFromCsv()
  .catch((err) => {
    console.error('[seed_rate_cards] Error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
