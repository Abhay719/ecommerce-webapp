import { Router } from 'express';
import {
  createOrder,
  getOrders,
  getOrderById,
} from '../controllers/orderController.js';
import { updateOrderStatus } from '../controllers/dashboardController.js';

const router = Router();

// POST /api/orders
router.post('/', createOrder);

// GET /api/orders
router.get('/', getOrders);

// GET /api/orders/:id
router.get('/:id', getOrderById);

// PATCH /api/orders/:id/status  body: { "status": "shipped" }
router.patch('/:id/status', updateOrderStatus);

export default router;
