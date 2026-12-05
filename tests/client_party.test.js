import { describe, it, expect } from 'vitest';
import { formatClientPartyLabel, sanitizeAdditionalClients } from '../src/utils/clientParty.js';

describe('Client Party Formatting (Additional Clients & Company)', () => {
  it('formats individual + additional spouse/partner names', () => {
    const label = formatClientPartyLabel({
      clientName: 'John Smith',
      clientType: 'INDIVIDUAL',
      additionalClients: [
        { name: 'Jane Smith', relationship: 'Wife', email: 'jane@example.com' },
        { name: '   ', relationship: 'Ignored' },
      ],
    });
    expect(label).toBe('John Smith & Jane Smith');
    expect(sanitizeAdditionalClients([{ name: 'Jane Smith', email: 'JANE@EXAMPLE.COM' }])).toHaveLength(1);
  });

  it('formats company client with attention to primary and additional contacts', () => {
    const label = formatClientPartyLabel({
      clientName: 'John Smith',
      clientType: 'COMPANY',
      clientCompanyName: 'Acme Property Ltd',
      additionalClients: [{ name: 'Jane Smith', relationship: 'Director' }],
    });
    expect(label).toBe('Acme Property Ltd (Attn: John Smith & Jane Smith)');
  });
});
