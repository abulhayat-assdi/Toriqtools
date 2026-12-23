import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { resolveProductPricing } from '@/lib/size-price';

// Checkout uses the current catalog price and options, including for saved cart lines.
export async function POST(req: NextRequest) {
  try {
    const { ids } = await req.json() as { ids: string[] };
    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ data: [] });
    }
    const products = await prisma.product.findMany({
      where: { id: { in: ids.slice(0, 50) }, is_available: true },
      select: { id: true, colors: true, sizes: true, price: true, original_price: true, discount: true },
    });
    return NextResponse.json({
      data: products.map((product) => ({ ...product, ...resolveProductPricing(product.price, product.sizes) })),
    });
  } catch {
    return NextResponse.json({ data: [] }, { status: 500 });
  }
}
