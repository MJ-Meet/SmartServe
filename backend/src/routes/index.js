import { Router } from 'express';
import healthRoutes from './health.routes.js';
import meRoutes from './me.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/me', meRoutes);

export default router;
