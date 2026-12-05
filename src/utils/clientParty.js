/**
 * Shared helpers for formatting primary + additional clients (spouse/partner/co-buyer)
 * and Company client details for Quotations and Terms of Engagement.
 */

export function sanitizeAdditionalClients(input) {
  if (!Array.isArray(input)) return [];
  return input
    .map((item) => ({
      name: String(item?.name || '').trim(),
      email: String(item?.email || '').trim().toLowerCase(),
      phone: String(item?.phone || '').trim(),
      relationship: String(item?.relationship || 'Partner / Co-Client').trim(),
    }))
    .filter((item) => Boolean(item.name));
}

export function formatClientPartyLabel({
  clientName = 'Valued Client',
  clientType = 'INDIVIDUAL',
  clientCompanyName = '',
  additionalClients = [],
} = {}) {
  const baseName = String(clientName || 'Valued Client').trim();
  const extraNames = sanitizeAdditionalClients(additionalClients).map((c) => c.name);
  const allIndividuals = extraNames.length > 0 ? `${baseName} & ${extraNames.join(' & ')}` : baseName;

  if (String(clientType || '').toUpperCase() === 'COMPANY' && String(clientCompanyName || '').trim()) {
    const comp = String(clientCompanyName).trim();
    return `${comp} (Attn: ${allIndividuals})`;
  }
  return allIndividuals;
}
