import { describe, it, expect } from 'vitest';
import { JOB_STAGES, JOB_STAGE_STEPS, isValidTransition, normalizeJobStage } from '../src/utils/jobStages.js';
import { DASHBOARD_COUNTER_WHERE } from '../src/utils/dashboardDefinitions.js';

function resolveAdmin6StepFromStage(stage, hasSignedTerms = false, hasPaidInvoice = false) {
  const s = normalizeJobStage(stage);
  if (s === 'COMPLETE') return 6;
  if (['INSPECTED', 'DRAFTING', 'QA_REVIEW'].includes(s)) return 5;
  if (s === 'BOOKED') return 4;
  if (s === 'PAID' || s === 'TERMS_SIGNED' || hasSignedTerms || hasPaidInvoice) return 3;
  if (s === 'QUOTE_ISSUED' || s === 'QUOTE_ACCEPTED') return 2;
  return 1;
}

describe('End-to-End Lifecycle Stage 1 -> Stage 6 & Dashboard Parity', () => {
  it('progresses sequentially from ENQUIRY to COMPLETE and stops at Step 5 on inspection completion', () => {
    expect(JOB_STAGES).toEqual([
      'ENQUIRY',
      'QUOTE_ISSUED',
      'QUOTE_ACCEPTED',
      'TERMS_SIGNED',
      'PAID',
      'BOOKED',
      'INSPECTED',
      'DRAFTING',
      'QA_REVIEW',
      'COMPLETE',
    ]);

    for (let i = 0; i < JOB_STAGES.length - 1; i += 1) {
      expect(isValidTransition(JOB_STAGES[i], JOB_STAGES[i + 1])).toBe(true);
      expect(JOB_STAGE_STEPS[JOB_STAGES[i]]).toBeLessThan(JOB_STAGE_STEPS[JOB_STAGES[i + 1]]);
    }

    // Confirming "inspection went ahead" moves to INSPECTED / DRAFTING -> Step 5 (never Step 6!)
    expect(resolveAdmin6StepFromStage('ENQUIRY')).toBe(1);
    expect(resolveAdmin6StepFromStage('QUOTE_ISSUED')).toBe(2);
    expect(resolveAdmin6StepFromStage('TERMS_SIGNED', true, false)).toBe(3);
    expect(resolveAdmin6StepFromStage('BOOKED', true, true)).toBe(4);
    expect(resolveAdmin6StepFromStage('INSPECTED', true, true)).toBe(5);
    expect(resolveAdmin6StepFromStage('DRAFTING', true, true)).toBe(5);
    expect(resolveAdmin6StepFromStage('QA_REVIEW', true, true)).toBe(5);
    expect(resolveAdmin6StepFromStage('COMPLETE', true, true)).toBe(6);
  });

  it('defines canonical dashboard counter where-clauses for quotes-to-submit and terms-to-send', () => {
    expect(DASHBOARD_COUNTER_WHERE['quotes-to-submit'].entity).toBe('lead');
    expect(DASHBOARD_COUNTER_WHERE['quotes-to-submit'].where).toMatchObject({
      isHistorical: false,
      status: { in: ['NEW', 'CONTACTED'] },
    });

    expect(DASHBOARD_COUNTER_WHERE['terms-to-send'].entity).toBe('job');
    expect(DASHBOARD_COUNTER_WHERE['terms-to-send'].where).toMatchObject({
      isHistorical: false,
      cancelled: false,
      stage: { in: ['QUOTE_ACCEPTED', 'PAID'] },
    });
  });
});
