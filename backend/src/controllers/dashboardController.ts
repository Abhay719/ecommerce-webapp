import type { Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { products as inMemoryProducts } from '../data/products.js';
import { CATEGORIES } from '../data/categories.js';
import { orders as inMemoryOrders } from './orderController.js';
import type { OrderStatus } from '../types/index.js';

/* ==========================================================================
   Normalized data model used by every dashboard endpoint.
   Data is read from PostgreSQL (Prisma) and falls back to the in-memory
   store when the database is unavailable, matching the other controllers.
   ========================================================================== */

interface NormItem {
  productId: string;
  title: string;
  image: string;
  category: string;
  price: number;
  quantity: number;
}

interface NormOrder {
  orderId: string;
  customerName: string;
  email: string;
  city: string;
  subtotal: number;
  shipping: number;
  tax: number;
  total: number;
  status: OrderStatus;
  createdAt: Date;
  items: NormItem[];
}

interface NormProduct {
  id: string;
  title: string;
  brand: string;
  image: string;
  category: string;
  price: number;
  stockCount: number;
  inStock: boolean;
  rating: number;
}

type RangeKey = '7d' | '30d' | '90d' | '12m' | 'all';
const RANGE_DAYS: Record<RangeKey, number | null> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '12m': 365,
  all: null,
};

const VALID_STATUSES: OrderStatus[] = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
const DAY_MS = 24 * 60 * 60 * 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;

function parseRange(value: unknown): RangeKey {
  return typeof value === 'string' && value in RANGE_DAYS ? (value as RangeKey) : '30d';
}

function parseLimit(value: unknown, fallback: number, max = 50): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

/** Returns [start, end) for the current range and the equal-length previous range. */
function getWindows(range: RangeKey) {
  const end = new Date();
  const days = RANGE_DAYS[range];
  if (days === null) {
    return { current: { start: new Date(0), end }, previous: null };
  }
  const start = new Date(end.getTime() - days * DAY_MS);
  const prevStart = new Date(start.getTime() - days * DAY_MS);
  return { current: { start, end }, previous: { start: prevStart, end: start } };
}

const inWindow = (o: NormOrder, w: { start: Date; end: Date }) =>
  o.createdAt >= w.start && o.createdAt < w.end;

/** Cancelled orders never count towards revenue/sales metrics. */
const isRevenueOrder = (o: NormOrder) => o.status !== 'cancelled';

function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null; // null = "new", no baseline
  return round2(((current - previous) / previous) * 100);
}

async function loadProducts(): Promise<NormProduct[]> {
  try {
    const rows = await prisma.product.findMany();
    if (rows.length > 0) {
      return rows.map((p) => ({
        id: p.id,
        title: p.title,
        brand: p.brand,
        image: p.image,
        category: p.categorySlug,
        price: Number(p.price),
        stockCount: p.stockCount,
        inStock: p.inStock,
        rating: Number(p.rating),
      }));
    }
  } catch (err) {
    console.warn('Dashboard: product query failed, using in-memory store:', (err as Error).message);
  }
  return inMemoryProducts.map((p) => ({
    id: p.id,
    title: p.title,
    brand: p.brand,
    image: p.image,
    category: p.category,
    price: p.price,
    stockCount: p.stockCount,
    inStock: p.inStock,
    rating: p.rating,
  }));
}

async function loadOrders(): Promise<NormOrder[]> {
  try {
    const rows = await prisma.order.findMany({
      include: { items: { include: { product: { select: { categorySlug: true } } } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((o) => ({
      orderId: o.orderId,
      customerName: o.customerName,
      email: o.email,
      city: o.city,
      subtotal: Number(o.subtotal),
      shipping: Number(o.shipping),
      tax: Number(o.tax),
      total: Number(o.total),
      status: (VALID_STATUSES.includes(o.status as OrderStatus) ? o.status : 'processing') as OrderStatus,
      createdAt: new Date(o.createdAt),
      items: o.items.map((it) => ({
        productId: it.productId ?? 'deleted',
        title: it.productTitle,
        image: it.productImage,
        category: it.product?.categorySlug ?? 'uncategorized',
        price: Number(it.productPrice),
        quantity: it.quantity,
      })),
    }));
  } catch (err) {
    console.warn('Dashboard: order query failed, using in-memory store:', (err as Error).message);
  }
  return inMemoryOrders.map((o) => ({
    orderId: o.orderId,
    customerName: o.customerName,
    email: o.email,
    city: o.city,
    subtotal: o.subtotal,
    shipping: o.shipping,
    tax: o.tax,
    total: o.total,
    status: o.status,
    createdAt: new Date(o.createdAt),
    items: o.items.map((it) => ({
      productId: it.product.id,
      title: it.product.title,
      image: it.product.image,
      category: it.product.category,
      price: Number(it.product.price),
      quantity: it.quantity,
    })),
  }));
}

function computeKpis(orders: NormOrder[]) {
  const paid = orders.filter(isRevenueOrder);
  const revenue = paid.reduce((s, o) => s + o.total, 0);
  const itemsSold = paid.reduce((s, o) => s + o.items.reduce((a, i) => a + i.quantity, 0), 0);
  const customers = new Set(paid.map((o) => o.email.toLowerCase())).size;
  return {
    revenue: round2(revenue),
    orders: paid.length,
    averageOrderValue: paid.length ? round2(revenue / paid.length) : 0,
    itemsSold,
    customers,
  };
}

/* ==========================================================================
   GET /api/dashboard/summary?range=7d|30d|90d|12m|all
   Headline KPI cards with % change vs. the previous period of equal length.
   ========================================================================== */
export const getDashboardSummary = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range);
  const lowStockThreshold = parseLimit(req.query.lowStockThreshold, 15, 1000);
  const [orders, products] = await Promise.all([loadOrders(), loadProducts()]);
  const { current, previous } = getWindows(range);

  const now = computeKpis(orders.filter((o) => inWindow(o, current)));
  const before = previous ? computeKpis(orders.filter((o) => inWindow(o, previous))) : null;

  const change = before
    ? {
        revenue: percentChange(now.revenue, before.revenue),
        orders: percentChange(now.orders, before.orders),
        averageOrderValue: percentChange(now.averageOrderValue, before.averageOrderValue),
        itemsSold: percentChange(now.itemsSold, before.itemsSold),
        customers: percentChange(now.customers, before.customers),
      }
    : null;

  const outOfStock = products.filter((p) => !p.inStock || p.stockCount <= 0).length;
  const lowStock = products.filter((p) => p.inStock && p.stockCount > 0 && p.stockCount <= lowStockThreshold).length;
  const pendingOrders = orders.filter((o) => o.status === 'pending' || o.status === 'processing').length;

  res.json({
    success: true,
    range,
    period: { start: current.start.toISOString(), end: current.end.toISOString() },
    kpis: now,
    change,
    inventory: {
      totalProducts: products.length,
      inventoryValue: round2(products.reduce((s, p) => s + p.price * Math.max(0, p.stockCount), 0)),
      lowStock,
      outOfStock,
    },
    pendingOrders,
  });
};

/* ==========================================================================
   GET /api/dashboard/sales?range=30d&interval=day|week|month
   Revenue & order count time series for charts (gaps filled with zeros).
   ========================================================================== */
export const getSalesTimeline = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range);
  const interval = ['day', 'week', 'month'].includes(String(req.query.interval))
    ? (String(req.query.interval) as 'day' | 'week' | 'month')
    : range === '12m' || range === 'all'
      ? 'month'
      : 'day';

  const orders = (await loadOrders()).filter(isRevenueOrder);
  const { current } = getWindows(range);
  const windowed = orders.filter((o) => inWindow(o, current));

  // For "all", start the series at the first order instead of 1970.
  let start = current.start;
  if (range === 'all') {
    const first = windowed.reduce<Date | null>((min, o) => (!min || o.createdAt < min ? o.createdAt : min), null);
    start = first ?? new Date(current.end.getTime() - 30 * DAY_MS);
  }

  const bucketKey = (d: Date): string => {
    const u = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    if (interval === 'month') return `${u.getUTCFullYear()}-${String(u.getUTCMonth() + 1).padStart(2, '0')}`;
    if (interval === 'week') {
      const day = u.getUTCDay() || 7; // ISO week starts Monday
      u.setUTCDate(u.getUTCDate() - day + 1);
    }
    return u.toISOString().slice(0, 10);
  };

  // Build empty buckets so the chart has a continuous x-axis.
  const buckets = new Map<string, { revenue: number; orders: number; itemsSold: number }>();
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  while (cursor <= current.end) {
    buckets.set(bucketKey(cursor), { revenue: 0, orders: 0, itemsSold: 0 });
    if (interval === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    else cursor.setUTCDate(cursor.getUTCDate() + (interval === 'week' ? 7 : 1));
  }

  for (const o of windowed) {
    const key = bucketKey(o.createdAt);
    const b = buckets.get(key) ?? { revenue: 0, orders: 0, itemsSold: 0 };
    b.revenue += o.total;
    b.orders += 1;
    b.itemsSold += o.items.reduce((s, i) => s + i.quantity, 0);
    buckets.set(key, b);
  }

  const series = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, v]) => ({ period, revenue: round2(v.revenue), orders: v.orders, itemsSold: v.itemsSold }));

  res.json({ success: true, range, interval, series });
};

/* ==========================================================================
   GET /api/dashboard/top-products?range=30d&limit=5&sortBy=revenue|units
   ========================================================================== */
export const getTopProducts = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range);
  const limit = parseLimit(req.query.limit, 5);
  const sortBy = req.query.sortBy === 'units' ? 'units' : 'revenue';

  const orders = (await loadOrders()).filter(isRevenueOrder);
  const { current } = getWindows(range);

  const stats = new Map<string, { productId: string; title: string; image: string; category: string; unitsSold: number; revenue: number; orders: number }>();
  for (const o of orders.filter((ord) => inWindow(ord, current))) {
    for (const it of o.items) {
      const s = stats.get(it.productId) ?? {
        productId: it.productId,
        title: it.title,
        image: it.image,
        category: it.category,
        unitsSold: 0,
        revenue: 0,
        orders: 0,
      };
      s.unitsSold += it.quantity;
      s.revenue += it.price * it.quantity;
      s.orders += 1;
      stats.set(it.productId, s);
    }
  }

  const products = [...stats.values()]
    .sort((a, b) => (sortBy === 'units' ? b.unitsSold - a.unitsSold : b.revenue - a.revenue))
    .slice(0, limit)
    .map((p) => ({ ...p, revenue: round2(p.revenue) }));

  res.json({ success: true, range, sortBy, products });
};

/* ==========================================================================
   GET /api/dashboard/categories?range=30d
   Revenue/units share per category plus catalog size per category.
   ========================================================================== */
export const getCategoryBreakdown = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range);
  const [orders, products] = await Promise.all([loadOrders(), loadProducts()]);
  const { current } = getWindows(range);

  const names = new Map(CATEGORIES.map((c) => [c.slug, c.name]));
  const stats = new Map<string, { revenue: number; unitsSold: number; productCount: number }>();
  const ensure = (slug: string) => {
    if (!stats.has(slug)) stats.set(slug, { revenue: 0, unitsSold: 0, productCount: 0 });
    return stats.get(slug)!;
  };

  products.forEach((p) => (ensure(p.category).productCount += 1));
  orders
    .filter((o) => isRevenueOrder(o) && inWindow(o, current))
    .forEach((o) =>
      o.items.forEach((it) => {
        const s = ensure(it.category);
        s.revenue += it.price * it.quantity;
        s.unitsSold += it.quantity;
      })
    );

  const totalRevenue = [...stats.values()].reduce((s, c) => s + c.revenue, 0);
  const categories = [...stats.entries()]
    .map(([slug, s]) => ({
      slug,
      name: names.get(slug as never) ?? slug,
      productCount: s.productCount,
      unitsSold: s.unitsSold,
      revenue: round2(s.revenue),
      revenueShare: totalRevenue ? round2((s.revenue / totalRevenue) * 100) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  res.json({ success: true, range, totalRevenue: round2(totalRevenue), categories });
};

/* ==========================================================================
   GET /api/dashboard/low-stock?threshold=15&limit=20
   Products that need restocking, most urgent first.
   ========================================================================== */
export const getLowStockProducts = async (req: Request, res: Response): Promise<void> => {
  const threshold = parseLimit(req.query.threshold, 15, 1000);
  const limit = parseLimit(req.query.limit, 20, 100);
  const products = await loadProducts();

  const items = products
    .filter((p) => p.stockCount <= threshold)
    .sort((a, b) => a.stockCount - b.stockCount)
    .slice(0, limit)
    .map((p) => ({
      id: p.id,
      title: p.title,
      brand: p.brand,
      image: p.image,
      category: p.category,
      price: p.price,
      stockCount: p.stockCount,
      status: p.stockCount <= 0 || !p.inStock ? 'out_of_stock' : 'low_stock',
    }));

  res.json({ success: true, threshold, count: items.length, products: items });
};

/* ==========================================================================
   GET /api/dashboard/recent-orders?limit=10&status=processing
   ========================================================================== */
export const getRecentOrders = async (req: Request, res: Response): Promise<void> => {
  const limit = parseLimit(req.query.limit, 10);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !VALID_STATUSES.includes(status as OrderStatus)) {
    res.status(400).json({ success: false, error: `Invalid status. Use one of: ${VALID_STATUSES.join(', ')}` });
    return;
  }

  const orders = (await loadOrders())
    .filter((o) => !status || o.status === status)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit)
    .map((o) => ({
      orderId: o.orderId,
      customerName: o.customerName,
      email: o.email,
      city: o.city,
      itemCount: o.items.reduce((s, i) => s + i.quantity, 0),
      total: round2(o.total),
      status: o.status,
      createdAt: o.createdAt.toISOString(),
    }));

  res.json({ success: true, count: orders.length, orders });
};

/* ==========================================================================
   GET /api/dashboard/order-status?range=30d
   Order counts per status (for a donut / pipeline widget).
   ========================================================================== */
export const getOrderStatusBreakdown = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range);
  const { current } = getWindows(range);
  const orders = (await loadOrders()).filter((o) => inWindow(o, current));

  const counts = Object.fromEntries(VALID_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
  orders.forEach((o) => (counts[o.status] += 1));

  res.json({ success: true, range, total: orders.length, statuses: counts });
};

/* ==========================================================================
   GET /api/dashboard/customers?range=all&limit=10
   Top customers by lifetime spend (grouped by email).
   ========================================================================== */
export const getTopCustomers = async (req: Request, res: Response): Promise<void> => {
  const range = parseRange(req.query.range ?? 'all');
  const limit = parseLimit(req.query.limit, 10);
  const { current } = getWindows(range);
  const orders = (await loadOrders()).filter((o) => isRevenueOrder(o) && inWindow(o, current));

  const byEmail = new Map<string, { name: string; email: string; city: string; orders: number; totalSpent: number; lastOrderAt: Date }>();
  for (const o of orders) {
    const key = o.email.toLowerCase();
    const c = byEmail.get(key) ?? { name: o.customerName, email: o.email, city: o.city, orders: 0, totalSpent: 0, lastOrderAt: o.createdAt };
    c.orders += 1;
    c.totalSpent += o.total;
    if (o.createdAt > c.lastOrderAt) c.lastOrderAt = o.createdAt;
    byEmail.set(key, c);
  }

  const customers = [...byEmail.values()]
    .sort((a, b) => b.totalSpent - a.totalSpent)
    .slice(0, limit)
    .map((c) => ({
      ...c,
      totalSpent: round2(c.totalSpent),
      averageOrderValue: round2(c.totalSpent / c.orders),
      lastOrderAt: c.lastOrderAt.toISOString(),
    }));

  res.json({ success: true, range, totalCustomers: byEmail.size, customers });
};

/* ==========================================================================
   PATCH /api/orders/:id/status   body: { "status": "shipped" }
   Lets the dashboard move an order through the fulfilment pipeline.
   Cancelling restores stock; un-cancelling deducts it again.
   ========================================================================== */
export const updateOrderStatus = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const status = req.body?.status as OrderStatus | undefined;

  if (!status || !VALID_STATUSES.includes(status)) {
    res.status(400).json({ success: false, error: `"status" is required and must be one of: ${VALID_STATUSES.join(', ')}` });
    return;
  }

  try {
    const existing = await prisma.order.findUnique({ where: { orderId: id }, include: { items: true } });
    if (existing) {
      const updated = await prisma.$transaction(async (tx) => {
        const wasCancelled = existing.status === 'cancelled';
        const nowCancelled = status === 'cancelled';
        if (wasCancelled !== nowCancelled) {
          for (const it of existing.items) {
            if (!it.productId) continue;
            const prod = await tx.product.findUnique({ where: { id: it.productId } });
            if (!prod) continue;
            const newStock = Math.max(0, prod.stockCount + (nowCancelled ? it.quantity : -it.quantity));
            await tx.product.update({ where: { id: prod.id }, data: { stockCount: newStock, inStock: newStock > 0 } });
          }
        }
        return tx.order.update({ where: { orderId: id }, data: { status } });
      });
      res.json({ success: true, order: { orderId: updated.orderId, status: updated.status, updatedAt: updated.updatedAt } });
      return;
    }
  } catch (err) {
    console.warn('Dashboard: status update via Prisma failed, trying in-memory:', (err as Error).message);
  }

  const order = inMemoryOrders.find((o) => o.orderId === id);
  if (!order) {
    res.status(404).json({ success: false, error: `Order with reference "${id}" was not found` });
    return;
  }

  const wasCancelled = order.status === 'cancelled';
  const nowCancelled = status === 'cancelled';
  if (wasCancelled !== nowCancelled) {
    for (const it of order.items) {
      const prod = inMemoryProducts.find((p) => p.id === it.product.id);
      if (!prod) continue;
      prod.stockCount = Math.max(0, prod.stockCount + (nowCancelled ? it.quantity : -it.quantity));
      prod.inStock = prod.stockCount > 0;
    }
  }
  order.status = status;
  res.json({ success: true, order: { orderId: order.orderId, status: order.status } });
};
