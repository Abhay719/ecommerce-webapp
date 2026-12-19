import { Router } from 'express';
import {
  getDashboardSummary,
  getSalesTimeline,
  getTopProducts,
  getCategoryBreakdown,
  getLowStockProducts,
  getRecentOrders,
  getOrderStatusBreakdown,
  getTopCustomers,
} from '../controllers/dashboardController.js';

const router = Router();

// GET /api/dashboard/summary?range=7d|30d|90d|12m|all
router.get('/summary', getDashboardSummary);

// GET /api/dashboard/sales?range=30d&interval=day|week|month
router.get('/sales', getSalesTimeline);

// GET /api/dashboard/top-products?range=30d&limit=5&sortBy=revenue|units
router.get('/top-products', getTopProducts);

// GET /api/dashboard/categories?range=30d
router.get('/categories', getCategoryBreakdown);

// GET /api/dashboard/low-stock?threshold=15&limit=20
router.get('/low-stock', getLowStockProducts);

// GET /api/dashboard/recent-orders?limit=10&status=processing
router.get('/recent-orders', getRecentOrders);

// GET /api/dashboard/order-status?range=30d
router.get('/order-status', getOrderStatusBreakdown);

// GET /api/dashboard/customers?range=all&limit=10
router.get('/customers', getTopCustomers);

export default router;
