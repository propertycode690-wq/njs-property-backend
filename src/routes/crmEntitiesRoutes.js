import { Router } from 'express';
import { verifyJWT, authorizeRoles } from '../middlewares/authMiddleware.js';
import {
  listContacts,
  getContactById,
  createContact,
  updateContact,
  mergeContacts,
  listProperties,
  getPropertyById,
  createProperty,
  updateProperty,
  mergeProperties,
} from '../controllers/crmEntitiesController.js';

export const contactsRouter = Router();
contactsRouter.use(verifyJWT);
contactsRouter.use(authorizeRoles('ADMIN'));
contactsRouter.get('/', listContacts);
contactsRouter.post('/', createContact);
contactsRouter.post('/merge', mergeContacts);
contactsRouter.get('/:id', getContactById);
contactsRouter.patch('/:id', updateContact);

export const propertiesRouter = Router();
propertiesRouter.use(verifyJWT);
propertiesRouter.use(authorizeRoles('ADMIN'));
propertiesRouter.get('/', listProperties);
propertiesRouter.post('/', createProperty);
propertiesRouter.post('/merge', mergeProperties);
propertiesRouter.get('/:id', getPropertyById);
propertiesRouter.patch('/:id', updateProperty);
