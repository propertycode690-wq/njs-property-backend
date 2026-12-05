import { getPropertyIntelligence, normalizeUkPostcode } from '../services/propertyIntelligenceService.js';

export const getPublicPropertyIntelligence = async (req, res, next) => {
  try {
    const rawPostcode = req.query?.postcode;
    const postcode = normalizeUkPostcode(rawPostcode);

    if (!postcode || postcode.length < 3 || postcode.length > 10) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid UK postcode (e.g. W5 2AA).',
      });
    }

    const data = await getPropertyIntelligence(postcode);
    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return next(err);
  }
};
