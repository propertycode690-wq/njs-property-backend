import { Router } from 'express';
import {
  getSurveyorJobs,
  getSurveyorJobById,
} from '../../controllers/surveyor/surveyorJobsController.js';
import {
  arriveOnSite,
  completeOnSite,
  getJobNotes,
  addJobNote,
  getJobPhotos,
  uploadJobPhotos,
  deleteJobPhoto,
  handleSitePhotoUpload,
} from '../../controllers/surveyor/surveyorFieldController.js';
import { getSurveyorCallRequests } from '../../controllers/customer/customerCallRequestController.js';
import { verifyJWT, authorizeRoles } from '../../middlewares/authMiddleware.js';

const router = Router();

router.use(verifyJWT);
router.use(authorizeRoles('SURVEYOR'));

// Surveyor Menu 3: My Jobs & Field Actions
router.get('/', getSurveyorJobs);
router.get('/call-requests', getSurveyorCallRequests);
router.get('/:id', getSurveyorJobById);
router.post('/:id/arrive', arriveOnSite);
router.post('/:id/complete', completeOnSite);
router.get('/:id/notes', getJobNotes);
router.post('/:id/notes', addJobNote);
router.get('/:id/photos', getJobPhotos);
router.post('/:id/photos', handleSitePhotoUpload, uploadJobPhotos);
router.delete('/:id/photos/:photoId', deleteJobPhoto);

export default router;

