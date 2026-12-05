/**
 * P37 Canonical Quote / Job Status Mapping
 * Single source of truth for status chips across My Quotes, Job File, and Dashboard.
 */

export const CANONICAL_STATUSES = {
  CANCELLED: { key: 'CANCELLED', label: 'Cancelled', color: 'rose' },
  BOOKED: { key: 'BOOKED', label: 'Booked', color: 'teal' },
  PAID: { key: 'PAID', label: 'Paid', color: 'emerald' },
  PAYMENT_CLAIMED: { key: 'PAYMENT_CLAIMED', label: 'Payment Claimed', color: 'amber' },
  TERMS_SIGNED: { key: 'TERMS_SIGNED', label: 'Terms Submitted/Signed', color: 'indigo' },
  TERMS_SENT: { key: 'TERMS_SENT', label: 'Terms Sent', color: 'violet' },
  QUOTE_ACCEPTED: { key: 'QUOTE_ACCEPTED', label: 'Quote Accepted', color: 'blue' },
  QUOTE_SENT: { key: 'QUOTE_SENT', label: 'Quote Sent', color: 'sky' },
  NEW_VIEWED: { key: 'NEW_VIEWED', label: 'New/Viewed', color: 'slate' },
};

export function resolveCanonicalQuoteStatus(quote) {
  const job = quote?.job || null;
  if (job?.cancelled || quote?.status === 'REJECTED') {
    return CANONICAL_STATUSES.CANCELLED;
  }

  const stage = String(job?.stage || '').toUpperCase();
  if (['BOOKED', 'INSPECTED', 'DRAFTING', 'QA_REVIEW', 'COMPLETE'].includes(stage)) {
    return CANONICAL_STATUSES.BOOKED;
  }

  const invoices = Array.isArray(job?.invoices) ? job.invoices : [];
  if (invoices.some((i) => i.status === 'PAID') || stage === 'PAID') {
    return CANONICAL_STATUSES.PAID;
  }
  if (invoices.some((i) => i.status === 'CLAIMED')) {
    return CANONICAL_STATUSES.PAYMENT_CLAIMED;
  }

  const terms = Array.isArray(job?.terms) ? job.terms : [];
  if (terms.some((t) => t.signed) || stage === 'TERMS_SIGNED') {
    return CANONICAL_STATUSES.TERMS_SIGNED;
  }
  if (terms.length > 0) {
    return CANONICAL_STATUSES.TERMS_SENT;
  }

  if (quote?.status === 'ACCEPTED' || stage === 'QUOTE_ACCEPTED') {
    return CANONICAL_STATUSES.QUOTE_ACCEPTED;
  }
  if (quote?.status === 'SENT' || stage === 'QUOTE_ISSUED') {
    return CANONICAL_STATUSES.QUOTE_SENT;
  }

  return CANONICAL_STATUSES.NEW_VIEWED;
}
