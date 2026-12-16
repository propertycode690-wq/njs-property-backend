import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';

/**
 * Superadmin Menu 4: Surveyors (Directory, Postcodes, Allocations)
 */

/**
 * Parse DD/MM/YYYY, YYYY-MM-DD, or ISO date inputs into UTC midnight Date, or null when cleared.
 */
export const parseOptionalDate = (value, fieldLabel = 'PII insurance expiry date') => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  const ukMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (ukMatch) {
    const dd = parseInt(ukMatch[1], 10);
    const mm = parseInt(ukMatch[2], 10);
    const yyyy = parseInt(ukMatch[3], 10);
    const parsed = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (
      parsed.getUTCFullYear() !== yyyy ||
      parsed.getUTCMonth() !== mm - 1 ||
      parsed.getUTCDate() !== dd
    ) {
      throw ApiError.badRequest(`Invalid ${fieldLabel}. Please use DD/MM/YYYY or YYYY-MM-DD.`);
    }
    return parsed;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw ApiError.badRequest(`Invalid ${fieldLabel}. Please use DD/MM/YYYY or YYYY-MM-DD.`);
  }
  return parsed;
};

/**
 * Extract and normalize validated SurveyorProfile fields from a request payload.
 */
export const buildSurveyorProfileData = (body = {}) => {
  const {
    accreditation,
    ricsNumber,
    piiPolicyNumber,
    piiExpiryDate,
    piiExpiry,
    piiValidated,
    postcodesCovered,
    maxLoad,
    available,
  } = body;

  const profileData = {};
  if (accreditation !== undefined && String(accreditation).trim()) {
    profileData.accreditation = String(accreditation).trim();
  }
  if (ricsNumber !== undefined) {
    profileData.ricsNumber = ricsNumber ? String(ricsNumber).trim() : null;
  }
  if (piiPolicyNumber !== undefined) {
    profileData.piiPolicyNumber = piiPolicyNumber ? String(piiPolicyNumber).trim() : null;
  }
  const rawExpiry = piiExpiryDate !== undefined ? piiExpiryDate : piiExpiry;
  if (rawExpiry !== undefined) {
    profileData.piiExpiryDate = parseOptionalDate(rawExpiry, 'PII insurance expiry date');
  }
  if (piiValidated !== undefined) {
    profileData.piiValidated = Boolean(piiValidated);
  }
  if (postcodesCovered !== undefined && String(postcodesCovered).trim()) {
    profileData.postcodesCovered = String(postcodesCovered).trim();
  }
  if (maxLoad !== undefined && maxLoad !== '') {
    const parsedMaxLoad = parseInt(maxLoad, 10);
    if (!Number.isNaN(parsedMaxLoad) && parsedMaxLoad > 0) {
      profileData.maxLoad = parsedMaxLoad;
    }
  }
  if (available !== undefined) {
    profileData.available = Boolean(available);
  }
  return profileData;
};
export const getSurveyors = async (req, res, next) => {
  try {
    const { accreditation, search } = req.query;

    const surveyors = await prisma.user.findMany({
      where: {
        role: 'SURVEYOR',
        ...(search
          ? {
              OR: [{ name: { contains: search } }, { email: { contains: search } }],
            }
          : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatar: true,
        status: true,
        surveyorProfile: true,
        assignedJobs: {
          select: {
            id: true,
            reference: true,
            propertyAddress: true,
            stage: true,
            inspectionDate: true,
            inspectionTime: true,
          },
          where: { stage: { not: 'COMPLETE' } },
        },
      },
      orderBy: { name: 'asc' },
    });

    let filtered = surveyors;
    if (accreditation) {
      filtered = surveyors.filter(
        (s) => s.surveyorProfile?.accreditation?.toLowerCase() === accreditation.toLowerCase()
      );
    }

    return ApiResponse.success(res, { surveyors: filtered, total: filtered.length });
  } catch (error) {
    next(error);
  }
};

export const getSurveyorsMetrics = async (req, res, next) => {
  try {
    const [surveyorCount, totalActiveLoad] = await Promise.all([
      prisma.user.count({ where: { role: 'SURVEYOR', status: 'ACTIVE' } }),
      prisma.surveyorProfile.aggregate({
        _sum: { activeLoad: true },
      }),
    ]);

    return ApiResponse.success(res, {
      accreditedPanel: surveyorCount,
      activeMonthlyLoad: totalActiveLoad._sum.activeLoad || 0,
      piiCompliance: '100% Validated',
    });
  } catch (error) {
    next(error);
  }
};

export const onboardSurveyor = async (req, res, next) => {
  try {
    const {
      name,
      email,
      phone,
      password = 'password123',
      accreditation = 'MRICS',
      ricsNumber,
      piiPolicyNumber,
      piiExpiryDate,
      piiExpiry,
      postcodesCovered = 'SW, W, WC, NW',
      maxLoad = 8,
    } = req.body;

    if (!name || !email) {
      throw ApiError.badRequest('Surveyor name and email are required');
    }

    const cleanEmail = email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({
      where: { email_role: { email: cleanEmail, role: 'SURVEYOR' } },
    });
    if (existing) {
      throw ApiError.badRequest('A surveyor with this email already exists');
    }

    const parsedPiiExpiryDate = parseOptionalDate(
      piiExpiryDate !== undefined ? piiExpiryDate : piiExpiry,
      'PII insurance expiry date'
    );

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const surveyor = await prisma.user.create({
      data: {
        name,
        email: cleanEmail,
        password: hashedPassword,
        role: 'SURVEYOR',
        phone,
        status: 'ACTIVE',
        require2faSetup: true,
        surveyorProfile: {
          create: {
            accreditation,
            ricsNumber,
            piiPolicyNumber,
            piiExpiryDate: parsedPiiExpiryDate ?? null,
            piiValidated: true,
            postcodesCovered,
            activeLoad: 0,
            maxLoad: parseInt(maxLoad, 10) || 8,
            rating: 5.0,
            available: true,
          },
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        surveyorProfile: true,
      },
    });

    return ApiResponse.created(res, { surveyor }, 'Surveyor onboarded successfully');
  } catch (error) {
    next(error);
  }
};

export const updateSurveyorProfile = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = parseInt(id, 10);
    const { name, email, phone, status } = req.body;

    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
      include: { surveyorProfile: true },
    });
    if (!existingUser) {
      throw ApiError.notFound(`Surveyor not found: ${id}`);
    }

    const userData = {};
    if (name !== undefined && String(name).trim()) userData.name = String(name).trim();
    if (phone !== undefined) userData.phone = phone ? String(phone).trim() : null;
    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        throw ApiError.badRequest('Please provide a valid email address');
      }
      if (cleanEmail !== existingUser.email) {
        const conflict = await prisma.user.findUnique({
          where: { email_role: { email: cleanEmail, role: existingUser.role } },
          select: { id: true },
        });
        if (conflict && conflict.id !== existingUser.id) {
          throw ApiError.badRequest('A surveyor account with this email address already exists');
        }
      }
      userData.email = cleanEmail;
    }
    if (status !== undefined) {
      const upper = String(status).toUpperCase();
      userData.status = upper.includes('INACTIVE') || upper.includes('BLOCK') ? 'INACTIVE' : 'ACTIVE';
    }

    const profileData = buildSurveyorProfileData(req.body);

    const result = await prisma.$transaction(async (tx) => {
      const updatedUser = Object.keys(userData).length > 0
        ? await tx.user.update({
            where: { id: userId },
            data: userData,
            select: { id: true, name: true, email: true, phone: true, status: true },
          })
        : {
            id: existingUser.id,
            name: existingUser.name,
            email: existingUser.email,
            phone: existingUser.phone,
            status: existingUser.status,
          };

      let profile = existingUser.surveyorProfile;
      if (!profile) {
        profile = await tx.surveyorProfile.create({
          data: {
            userId,
            accreditation: profileData.accreditation || 'Surveyor',
            postcodesCovered: profileData.postcodesCovered || 'SW, W, KT',
            activeLoad: 0,
            maxLoad: profileData.maxLoad || 8,
            piiValidated: profileData.piiValidated !== undefined ? profileData.piiValidated : true,
            ...(profileData.ricsNumber !== undefined ? { ricsNumber: profileData.ricsNumber } : {}),
            ...(profileData.piiPolicyNumber !== undefined ? { piiPolicyNumber: profileData.piiPolicyNumber } : {}),
            ...(profileData.piiExpiryDate !== undefined ? { piiExpiryDate: profileData.piiExpiryDate } : {}),
            ...(profileData.available !== undefined ? { available: profileData.available } : { available: true }),
          },
        });
      } else if (Object.keys(profileData).length > 0) {
        profile = await tx.surveyorProfile.update({
          where: { userId },
          data: profileData,
        });
      }

      return { user: updatedUser, profile };
    });

    return ApiResponse.success(res, result, 'Surveyor profile updated successfully');
  } catch (error) {
    next(error);
  }
};

