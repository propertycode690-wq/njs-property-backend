/**
 * P35 Canonical SurveyBooker-style Dashboard Counter Definitions.
 * Shared between GET /api/v1/dashboard/summary and filtered list endpoints
 * so counter numbers always equal the exact filtered list row counts.
 */

export const DASHBOARD_COUNTER_WHERE = {
  'not-viewed': {
    entity: 'lead',
    where: { isHistorical: false, viewedAt: null, status: { not: 'LOST' } },
  },
  'quotes-to-submit': {
    entity: 'lead',
    where: { isHistorical: false, status: { in: ['NEW', 'CONTACTED'] }, quotes: { none: { deletedAt: null } } },
  },
  'terms-to-send': {
    entity: 'job',
    where: {
      isHistorical: false,
      cancelled: false,
      stage: { in: ['QUOTE_ACCEPTED', 'PAID'] },
      terms: { none: { signed: true } },
    },
  },
  'appointments-to-book': {
    entity: 'job',
    where: {
      isHistorical: false,
      cancelled: false,
      stage: { in: ['PAID', 'TERMS_SIGNED'] },
      appointments: { none: { status: { in: ['TO_CONFIRM', 'CONFIRMED', 'SCHEDULED'] } } },
    },
  },
  'appointments-to-confirm': {
    entity: 'job',
    where: {
      isHistorical: false,
      cancelled: false,
      appointments: { some: { status: { in: ['TO_CONFIRM', 'PROPOSED'] } } },
    },
  },
  'reports-to-submit': {
    entity: 'job',
    where: {
      isHistorical: false,
      cancelled: false,
      OR: [
        { stage: { in: ['INSPECTED', 'DRAFTING'] } },
        { reportVersions: { some: { status: 'QA_REJECTED' } }, stage: { not: 'COMPLETE' } },
      ],
    },
  },
};
