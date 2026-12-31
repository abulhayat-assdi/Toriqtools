import { prisma } from '@/lib/db';
import { Image, Grid2X2, Package, Star, ArrowRight, Tag, DollarSign, ShoppingCart, Layers, RotateCcw, Clock } from 'lucide-react';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

const sections = [
  { label: 'Site Banner', href: '/admin/hero-banner', icon: Image, desc: 'Site icon, logo, hero banner & text' },
  { label: 'Categories', href: '/admin/categories', icon: Grid2X2, desc: 'Manage the 4 shop categories' },
  { label: 'Products', href: '/admin/products', icon: Package, desc: 'Bestsellers & gift products' },
  { label: 'Testimonials', href: '/admin/testimonials', icon: Star, desc: 'Celebrity cards & customer reviews' },
  { label: 'Coupon Codes', href: '/admin/coupons', icon: Tag, desc: 'Create & manage discount coupons' },
];

export default async function AdminDashboard() {
  const [
    productsCount,
    categoriesCount,
    orderSuccessCount,
    orderPendingCount,
    returnedOrdersCount,
    completedOrders,
  ] = await Promise.all([
    prisma.product.count(),
    prisma.category.count(),
    prisma.order.count({ where: { status: { in: ['completed', 'delivered'] } } }),
    prisma.order.count({ where: { status: { notIn: ['completed', 'delivered', 'cancelled', 'returned', 'failed'] } } }),
    prisma.order.count({ where: { status: 'returned' } }),
    prisma.order.findMany({
      where: { status: { in: ['completed', 'delivered'] } },
      select: { total: true },
    }),
  ]);

  const totalRevenue = completedOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
  const fmt = (n: number) => `৳${n.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Dashboard</h1>
        <p className="text-slate-500 mt-1">Welcome back — here is your site overview.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-emerald-500/10 text-emerald-700 rounded-xl flex items-center justify-center shrink-0">
              <DollarSign size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Total Revenue</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{fmt(totalRevenue)}</h3>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-blue-500/10 text-blue-700 rounded-xl flex items-center justify-center shrink-0">
              <ShoppingCart size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Order Success</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{orderSuccessCount}</h3>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-amber-500/10 text-amber-700 rounded-xl flex items-center justify-center shrink-0">
              <Clock size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Order Pending</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{orderPendingCount}</h3>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-rose-500/10 text-rose-400 rounded-xl flex items-center justify-center shrink-0">
              <RotateCcw size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Returned Orders</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{returnedOrdersCount}</h3>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-purple-500/10 text-purple-700 rounded-xl flex items-center justify-center shrink-0">
              <Package size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Total Products</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{productsCount}</h3>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 flex flex-col items-center justify-center hover:border-slate-300 transition-all shadow-xl shadow-black/5 text-center gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-orange-500/10 text-orange-700 rounded-xl flex items-center justify-center shrink-0">
              <Layers size={20} />
            </div>
            <p className="text-sm font-medium text-slate-500">Total Categories</p>
          </div>
          <h3 className="text-3xl font-bold text-slate-900">{categoriesCount}</h3>
        </div>

      </div>

      <div>
        <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-4">
          Manage Sections
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {sections.map(({ label, href, icon: Icon, desc }) => (
            <Link key={href} href={href} className="group">
              <div className="bg-white border border-slate-200 rounded-xl p-4 hover:border-blue-500/50 hover:bg-slate-900/5 transition-all flex items-start gap-4 h-full shadow-lg shadow-black/5">
                <div className="w-10 h-10 rounded-lg bg-blue-500/10 text-blue-700 flex items-center justify-center flex-shrink-0 group-hover:bg-blue-500 group-hover:text-white transition-colors">
                  <Icon size={18} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-slate-900 text-sm mb-1 truncate">{label}</p>
                  <p className="text-xs text-slate-500 line-clamp-2">{desc}</p>
                </div>
                <ArrowRight size={16} className="text-slate-600 group-hover:text-blue-700 transition-colors mt-1" />
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
