import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/config/db.js', () => ({
  prisma: {
    emailTemplate: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve(data)),
    },
  },
}));

import { renderStage2QuoteEmail } from '../src/services/twoStageEmailService.js';

describe('Quote Preview vs Sent Email Parity', () => {
  it('renders identical subject and HTML for preview and sent email for the same quote', async () => {
    const sharedInput = {
      clientName: 'Natasha Kaur',
      propertyAddress: '18 Highfield Avenue, SG2 7TZ',
      serviceType: 'RICS Level 2 Home Survey (Homebuyer)',
      quoteLink: 'https://njspropertygroup.com/customer/my-quotations?leadId=15315',
      vatStatus: 'REGISTERED',
      baseFee: 550,
      discount: 0,
      vatAmount: 110,
      totalAmount: 660,
      isLsdSource: true,
      lsdEstimate: '£595.00',
    };

    const previewRender = await renderStage2QuoteEmail(sharedInput);
    const sendRender = await renderStage2QuoteEmail({
      ...sharedInput,
      quote: {
        id: 999,
        baseFee: 550,
        vatAmount: 110,
        totalAmount: 660,
      },
    });

    expect(previewRender.subject).toBe(sendRender.subject);
    expect(previewRender.html).toBe(sendRender.html);
    expect(previewRender.bodyHtml).toBe(sendRender.bodyHtml);
    expect(previewRender.html).toContain('£660.00');
    expect(previewRender.html).toContain('18 Highfield Avenue, SG2 7TZ');
    expect(previewRender.html).toContain('LSD ESTIMATE');
    expect(previewRender.html).toContain('Here is your official home survey quotation');
    expect(previewRender.html).toContain('TOTAL FIXED QUOTATION FEE');
    expect(previewRender.html).toContain('WHAT IS INCLUDED IN YOUR SURVEY SERVICE');
    expect(previewRender.html).toContain('Review &amp; Accept Your Quote');
  });
});
