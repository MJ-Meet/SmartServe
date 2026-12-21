import { Router } from 'express';
import healthRoutes from './health.routes.js';
import meRoutes from './me.routes.js';
import restaurantsRoutes from './restaurants.routes.js';
import invitationsRoutes from './invitations.routes.js';
import publicQrRoutes from './publicQr.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/me', meRoutes);
router.use('/restaurants', restaurantsRoutes);
router.use('/invitations', invitationsRoutes);
router.use('/public/qr', publicQrRoutes);

export default router;
