import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = {
  job: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
  },
  lead: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
  },
  user: {
    findMany: vi.fn(async () => []),
    findUnique: vi.fn(async () => null),
  },
  quote: {
    findMany: vi.fn(async () => []),
  },
  property: {
    findMany: vi.fn(async () => []),
  },
  contact: {
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
  },
  callLog: { findMany: vi.fn(async () => []) },
  complaintLog: { findMany: vi.fn(async () => []) },
  message: { findMany: vi.fn(async () => []) },
  emailLog: { findMany: vi.fn(async () => []) },
  activityEvent: { findMany: vi.fn(async () => []) },
};

vi.mock('../src/config/db.js', () => ({ prisma: prismaMock }));

const { globalSearch } = await import('../src/controllers/searchController.js');
const { getClientFile } = await import('../src/controllers/crmAndLeadsController.js');

const createRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

describe('globalSearch & getClientFile fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes quote Decimal totalAmount to Number and deduplicates repeat property jobs per client', async () => {
    prismaMock.quote.findMany.mockResolvedValueOnce([
      {
        id: 11,
        reference: 'Q-2026-0011',
        leadId: 100,
        jobId: 200,
        totalAmount: '900.00',
        status: 'SENT',
        lead: { id: 100, clientName: 'Anna', clientEmail: 'ana@example.invalid', propertyAddress: '1 High St' },
        job: null,
      },
      {
        id: 12,
        reference: 'Q-2026-0012',
        leadId: 101,
        jobId: 201,
        totalAmount: { toString: () => '750.50', valueOf: () => '750.50' },
        status: 'DRAFT',
        lead: null,
        job: null,
      },
    ]);

    prismaMock.property.findMany.mockResolvedValueOnce([
      {
        id: 55,
        addressLine1: '10 High Street',
        town: 'Amersham',
        postcode: 'HP6 6SE',
        jobs: [
          {
            id: 200,
            leadId: 100,
            reference: 'JOB-1',
            clientName: 'Anna Denton',
            clientEmail: 'ana@example.invalid',
            contactId: 33,
          },
          {
            id: 201,
            leadId: 101,
            reference: 'JOB-2',
            clientName: 'Anna Denton',
            clientEmail: 'ANA@example.invalid',
            contactId: 33,
          },
        ],
      },
    ]);

    const req = { user: { id: 1, role: 'ADMIN' }, query: { q: 'HP6 6SE' } };
    const res = createRes();
    const next = vi.fn();

    await globalSearch(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const { quotes, properties } = res.body.data.results;
    expect(typeof quotes[0].totalAmount).toBe('number');
    expect(quotes[0].totalAmount).toBe(900);
    expect(quotes[1].totalAmount).toBe(750.5);

    expect(properties[0].town).toBe('Amersham');
    expect(properties[0].linkedCustomers).toHaveLength(1);
    expect(properties[0].linkedCustomers[0].email).toBe('ana@example.invalid');
  });

  it('includes UK phone variants when searching numeric phone strings in globalSearch', async () => {
    const req = { user: { id: 1, role: 'ADMIN' }, query: { q: '+447700900123' } };
    const res = createRes();
    const next = vi.fn();

    await globalSearch(req, res, next);

    expect(next).not.toHaveBeenCalled();
    const contactCall = prismaMock.contact.findMany.mock.calls[0][0];
    const phoneQueries = contactCall.where.OR.filter((c) => c.phone).map((c) => c.phone.contains);
    expect(phoneQueries).toContain('07700 900123');
    expect(phoneQueries).toContain('07700900123');
  });

  it('resolves contactId-only getClientFile lookup without falling back to Unnamed Client', async () => {
    prismaMock.contact.findUnique.mockResolvedValueOnce({
      id: 42,
      name: 'Avi Contact Only',
      email: null,
      phone: '07700 900999',
    });
    prismaMock.job.findMany.mockResolvedValueOnce([]);

    const req = { query: { contactId: '42' } };
    const res = createRes();
    const next = vi.fn();

    await getClientFile(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.body.data.client.name).toBe('Avi Contact Only');
    expect(res.body.data.client.phone).toBe('07700 900999');
  });
});
