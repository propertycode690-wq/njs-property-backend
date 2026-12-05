import PDFDocument from 'pdfkit';

/**
 * GET /api/v1/public/buyer-checklist.pdf
 * Generates a downloadable plain-English Homebuyer Survey Preparation Checklist PDF.
 * Practical guidance only — marked for client review.
 */
export const downloadBuyerChecklistPdf = async (_req, res) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="NJS-Homebuyer-Survey-Checklist.pdf"');

  const doc = new PDFDocument({ margin: 48, size: 'A4' });
  doc.pipe(res);

  doc
    .fontSize(18)
    .fillColor('#0B1F4D')
    .text('NJS Property Group — Homebuyer Survey Checklist', { align: 'left' });

  doc
    .moveDown(0.4)
    .fontSize(10)
    .fillColor('#475569')
    .text('Practical pre-purchase preparation guide (For Client Review — General Guidance Only)');

  doc.moveDown(1);

  const sections = [
    {
      heading: '1. Before You Book Your Survey',
      items: [
        'Confirm property age, construction type, and whether any extensions or loft conversions exist.',
        'Check if the property is listed or in a conservation area.',
        'Choose the right survey level (Level 2 Homebuyer, Level 3 Building Survey, or New-Build Snagging).',
        'Ask the estate agent or vendor whether loft hatches, outbuildings, and garages will be accessible.',
      ],
    },
    {
      heading: '2. During Viewing & Preparation',
      items: [
        'Look for damp staining, flaking paint, musty odours, or condensation on windows.',
        'Check external ground levels relative to airbricks and damp-proof courses.',
        'Note any uneven floors, stepped masonry cracks, or doors/windows that stick.',
        'Share any specific concerns with your surveyor before the inspection date.',
      ],
    },
    {
      heading: '3. After Receiving Your Report',
      items: [
        'Read all Condition Rating 3 (Urgent) and Condition Rating 2 (Maintenance) items carefully.',
        'Pass any flagged alteration, guarantee, or boundary notes to your conveyancer.',
        'Obtain specialist contractor quotations for urgent defects before exchange of contracts.',
        'Book a follow-up call with your surveyor if anything in the report needs clarification.',
      ],
    },
  ];

  for (const sec of sections) {
    doc.fontSize(12).fillColor('#0F172A').text(sec.heading);
    doc.moveDown(0.35);
    for (const item of sec.items) {
      doc.fontSize(10).fillColor('#334155').text(`•  ${item}`, { indent: 10 });
      doc.moveDown(0.2);
    }
    doc.moveDown(0.7);
  }

  doc
    .fontSize(9)
    .fillColor('#64748B')
    .text('NJS Property Group — General buyer guidance only; not legal or regulatory advice.', {
      align: 'left',
    });

  doc.end();
};
