import 'dotenv/config';
import { prisma } from '../src/config/db.js';
import { sendViaProvider } from '../src/services/emailProvider.js';

const recipient = (process.argv[2] || '').trim();

if (!recipient || !recipient.includes('@')) {
  console.error('Usage: node scripts/test-email.js <recipient@example.com>');
  process.exit(1);
}

async function main() {
  const from = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'NJS Property Group <info@njspropertygroup.com>';
  const res = await sendViaProvider({
    from,
    to: recipient,
    subject: 'NJS Property Group — SMTP / Email Provider Test',
    html: `<p>This is a local test email dispatched via <strong>sendViaProvider</strong> at ${new Date().toISOString()}.</p>`,
    templateKey: 'MANUAL_TEST_EMAIL',
    recipientRole: 'ADMIN',
  });

  console.log(
    JSON.stringify(
      {
        success: Boolean(res?.success),
        provider: res?.provider || null,
        messageId: res?.messageId || null,
        emailLogId: res?.emailLogId || null,
        error: res?.error || null,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error('Test email failed:', err?.message || String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
