import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockFindUnique = vi.hoisted(() => vi.fn());

vi.mock('../src/config/db.js', () => ({
  prisma: {
    systemSetting: {
      findUnique: mockFindUnique,
    },
  },
}));

import {
  getEffectiveAdmin2faPolicy,
  invalidateAdmin2faPolicyCache,
} from '../src/services/admin2faPolicyService.js';

describe('admin2faPolicyService TTL cache & invalidation', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    invalidateAdmin2faPolicyCache();
    mockFindUnique.mockReset();
    process.env.NODE_ENV = 'staging';
  });

  afterEach(() => {
    invalidateAdmin2faPolicyCache();
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('caches admin_2fa_policy lookups within TTL and clears immediately on invalidation', async () => {
    mockFindUnique.mockResolvedValue({ value: 'OFF' });

    const first = await getEffectiveAdmin2faPolicy();
    const second = await getEffectiveAdmin2faPolicy();
    expect(first.policy).toBe('OFF');
    expect(second.policy).toBe('OFF');
    expect(mockFindUnique).toHaveBeenCalledTimes(1);

    mockFindUnique.mockResolvedValue({ value: 'REQUIRED' });
    invalidateAdmin2faPolicyCache();

    const third = await getEffectiveAdmin2faPolicy();
    expect(third.policy).toBe('REQUIRED');
    expect(mockFindUnique).toHaveBeenCalledTimes(2);
  });
});
