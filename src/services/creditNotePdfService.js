import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { prisma } from '../config/db.js';
import { STORAGE_ROOT } from '../utils/fileStorage.js';

export async function generateCreditNotePdf({
  creditNoteNo,
  job,
  invoice,
  amount,
  reason,
  bankReference,
  refundDate,
  recordedById,
}) {
  const docsDir = path.join(STORAGE_ROOT, 'documents');
  if (!fs.existsSync(docsDir)) {
    fs.mkdirSync(docsDir, { recursive: true });
  }

  const filename = `Credit_Note_${creditNoteNo}_${Date.now()}.pdf`;
  const absPath = path.join(docsDir, filename);

  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const stream = fs.createWriteStream(absPath);
    doc.pipe(stream);

    doc.fontSize(18).text('NJS Property Group — Credit Note', { align: 'left' });
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor('#475569').text(`Credit Note No: ${creditNoteNo}`);
    doc.text(`Date Issued: ${(refundDate ? new Date(refundDate) : new Date()).toLocaleDateString('en-GB')}`);
    doc.text(`Original Invoice: ${invoice.invoiceNumber}`);
    doc.text(`Job Reference: ${job.reference}`);
    doc.moveDown();

    doc.fillColor('#0F172A').fontSize(12).text('Client & Property Details');
    doc.fontSize(10).text(`Client: ${job.clientName}`);
    doc.text(`Property: ${job.propertyAddress}, ${job.postcode}`);
    doc.moveDown();

    doc.fontSize(12).text('Refund Summary (Bank Transfer / BACS)');
    doc.fontSize(10).text(`Refund Amount: £${Number(amount).toFixed(2)}`);
    doc.text(`Reason: ${reason}`);
    if (bankReference) doc.text(`Bank Reference: ${bankReference}`);
    doc.moveDown();

    doc.fontSize(9).fillColor('#64748B').text('NJS Property Group Ltd — Regulated by RICS');
    doc.end();

    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  const stats = fs.statSync(absPath);
  const document = await prisma.document.create({
    data: {
      jobId: job.id,
      type: 'CREDIT_NOTE',
      originalName: `Credit_Note_${creditNoteNo}.pdf`,
      mime: 'application/pdf',
      size: stats.size,
      storagePath: path.join('documents', filename).replace(/\\/g, '/'),
      uploadedById: recordedById,
      visibleToCustomer: true,
    },
  });

  return document;
}
