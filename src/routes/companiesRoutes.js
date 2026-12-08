import { Router } from 'express';
import {
  getCompanies,
  getCompaniesMetrics,
  createCompany,
  updateCompany,
  deleteCompany,
} from '../controllers/companiesController.js';
import { getCompanyById, mergeCompanies } from '../controllers/crmEntitiesController.js';
import { verifyJWT, authorizeRoles, authorizeOwner } from '../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('ADMIN'));

// Menu 3: Companies Endpoints
router.get('/', getCompanies);
router.get('/metrics', getCompaniesMetrics);
router.post('/merge', authorizeOwner, mergeCompanies);
router.get('/:id', getCompanyById);
router.post('/', createCompany);
router.patch('/:id', updateCompany);
router.delete('/:id', authorizeOwner, deleteCompany);

export default router;

