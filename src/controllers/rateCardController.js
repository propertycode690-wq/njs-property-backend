import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';

const rateCardSchema = z.object({
  service: z.string().trim().min(2).max(160),
  propertyType: z.string().trim().min(1).max(64).optional().default('all'),
  bedroomsMin: z.coerce.number().int().min(0).max(30).optional().default(1),
  bedroomsMax: z.coerce.number().int().min(0).max(30).optional().default(10),
  valueBandMin: z.union([z.coerce.number(), z.null()]).optional().nullable(),
  valueBandMax: z.union([z.coerce.number(), z.null()]).optional().nullable(),
  ageBand: z.string().trim().max(64).optional().nullable().default('all'),
  baseFee: z.coerce.number().positive(),
  inclusions: z.string().optional().nullable(),
  active: z.boolean().optional().default(true),
  validFrom: z.string().optional(),
  validTo: z.string().optional().nullable(),
});

const pricingRuleSchema = z.object({
  name: z.string().trim().min(2).max(160),
  ruleType: z.enum(['POSTCODE_PREFIX', 'LISTED_BUILDING', 'AGE_OVER', 'EXTRA', 'VALUE_BAND']),
  matchValue: z.string().trim().max(255).optional().nullable(),
  surchargeType: z.enum(['FIXED', 'PERCENT']).optional().default('FIXED'),
  amount: z.coerce.number().min(0),
  active: z.boolean().optional().default(true),
});

export const listRateCards = async (req, res, next) => {
  try {
    const [rateCards, pricingRules] = await Promise.all([
      prisma.rateCard.findMany({ orderBy: [{ service: 'asc' }, { bedroomsMin: 'asc' }, { id: 'asc' }] }),
      prisma.pricingRule.findMany({ orderBy: { id: 'asc' } }),
    ]);
    return ApiResponse.success(res, { rateCards, pricingRules });
  } catch (error) {
    next(error);
  }
};

export const createRateCard = async (req, res, next) => {
  try {
    const parsed = rateCardSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid rate card data');
    }
    const d = parsed.data;
    const card = await prisma.rateCard.create({
      data: {
        service: d.service,
        propertyType: d.propertyType,
        bedroomsMin: d.bedroomsMin,
        bedroomsMax: d.bedroomsMax,
        valueBandMin: d.valueBandMin !== null && d.valueBandMin !== undefined ? new Prisma.Decimal(d.valueBandMin) : null,
        valueBandMax: d.valueBandMax !== null && d.valueBandMax !== undefined ? new Prisma.Decimal(d.valueBandMax) : null,
        ageBand: d.ageBand || 'all',
        baseFee: new Prisma.Decimal(d.baseFee),
        inclusions: d.inclusions || null,
        active: d.active,
        validFrom: d.validFrom ? new Date(d.validFrom) : new Date(),
        validTo: d.validTo ? new Date(d.validTo) : null,
      },
    });
    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'RATE_CARD_CREATED',
        details: `RateCard #${card.id} created: ${card.service} (${card.propertyType}, ${card.bedroomsMin}-${card.bedroomsMax} beds) @ £${card.baseFee}`,
      },
    });
    return ApiResponse.created(res, { rateCard: card }, 'Rate card created');
  } catch (error) {
    next(error);
  }
};

export const updateRateCard = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.rateCard.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Rate card not found');

    const parsed = rateCardSchema.partial().safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid rate card update');
    }
    const d = parsed.data;
    const card = await prisma.rateCard.update({
      where: { id },
      data: {
        ...(d.service !== undefined ? { service: d.service } : {}),
        ...(d.propertyType !== undefined ? { propertyType: d.propertyType } : {}),
        ...(d.bedroomsMin !== undefined ? { bedroomsMin: d.bedroomsMin } : {}),
        ...(d.bedroomsMax !== undefined ? { bedroomsMax: d.bedroomsMax } : {}),
        ...(d.valueBandMin !== undefined ? { valueBandMin: d.valueBandMin === null ? null : new Prisma.Decimal(d.valueBandMin) } : {}),
        ...(d.valueBandMax !== undefined ? { valueBandMax: d.valueBandMax === null ? null : new Prisma.Decimal(d.valueBandMax) } : {}),
        ...(d.ageBand !== undefined ? { ageBand: d.ageBand } : {}),
        ...(d.baseFee !== undefined ? { baseFee: new Prisma.Decimal(d.baseFee) } : {}),
        ...(d.inclusions !== undefined ? { inclusions: d.inclusions } : {}),
        ...(d.active !== undefined ? { active: d.active } : {}),
        ...(d.validFrom !== undefined ? { validFrom: new Date(d.validFrom) } : {}),
        ...(d.validTo !== undefined ? { validTo: d.validTo ? new Date(d.validTo) : null } : {}),
      },
    });
    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'RATE_CARD_UPDATED',
        details: `RateCard #${card.id} updated: ${card.service} @ £${card.baseFee} (active=${card.active})`,
      },
    });
    return ApiResponse.success(res, { rateCard: card }, 'Rate card updated');
  } catch (error) {
    next(error);
  }
};

export const deleteRateCard = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.rateCard.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Rate card not found');

    await prisma.rateCard.delete({ where: { id } });
    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'RATE_CARD_DELETED',
        details: `RateCard #${id} deleted (${existing.service} @ £${existing.baseFee})`,
      },
    });
    return ApiResponse.success(res, { id }, 'Rate card deleted');
  } catch (error) {
    next(error);
  }
};

export const createPricingRule = async (req, res, next) => {
  try {
    const parsed = pricingRuleSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid pricing rule');
    }
    const d = parsed.data;
    const rule = await prisma.pricingRule.create({
      data: {
        name: d.name,
        ruleType: d.ruleType,
        matchValue: d.matchValue || null,
        surchargeType: d.surchargeType,
        amount: new Prisma.Decimal(d.amount),
        active: d.active,
      },
    });
    await prisma.auditLog.create({
      data: {
        userId: req.user.id,
        action: 'PRICING_RULE_CREATED',
        details: `PricingRule #${rule.id} created: ${rule.name} (${rule.ruleType})`,
      },
    });
    return ApiResponse.created(res, { pricingRule: rule }, 'Pricing rule created');
  } catch (error) {
    next(error);
  }
};

export const updatePricingRule = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.pricingRule.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Pricing rule not found');
    const parsed = pricingRuleSchema.partial().safeParse(req.body || {});
    if (!parsed.success) {
      throw ApiError.badRequest(parsed.error.issues[0]?.message || 'Invalid pricing rule update');
    }
    const d = parsed.data;
    const rule = await prisma.pricingRule.update({
      where: { id },
      data: {
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.ruleType !== undefined ? { ruleType: d.ruleType } : {}),
        ...(d.matchValue !== undefined ? { matchValue: d.matchValue } : {}),
        ...(d.surchargeType !== undefined ? { surchargeType: d.surchargeType } : {}),
        ...(d.amount !== undefined ? { amount: new Prisma.Decimal(d.amount) } : {}),
        ...(d.active !== undefined ? { active: d.active } : {}),
      },
    });
    return ApiResponse.success(res, { pricingRule: rule }, 'Pricing rule updated');
  } catch (error) {
    next(error);
  }
};

export const deletePricingRule = async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.pricingRule.findUnique({ where: { id } });
    if (!existing) throw ApiError.notFound('Pricing rule not found');
    await prisma.pricingRule.delete({ where: { id } });
    return ApiResponse.success(res, { id }, 'Pricing rule deleted');
  } catch (error) {
    next(error);
  }
};
