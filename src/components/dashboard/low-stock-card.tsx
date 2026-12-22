'use client';

import * as React from 'react';
import Link from 'next/link';
import { lowStockUnits } from '@/lib/cashier';
import type { Product } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertTriangle } from 'lucide-react';

// Daftar stok menipis di dashboard: unit jual yang stok tersedianya
// mencapai/di bawah stok minimumnya. Tidak tampil bila tidak ada
// yang menipis atau belum ada stok minimum diatur.
export function LowStockCard({ products }: { products: Product[] }) {
  const units = React.useMemo(() => lowStockUnits(products || []), [products]);
  if (units.length === 0) return null;
  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="font-headline tracking-wider">
          <AlertTriangle className="mr-2 inline h-5 w-5 text-destructive" />
          Stok Menipis ({units.length})
        </CardTitle>
        <CardDescription>
          Stok tersedia mencapai/di bawah stok minimum. Pertimbangkan pembelian ulang.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5">
        {units.slice(0, 10).map((unit) => (
          <div
            key={`${unit.productId}::${unit.variantId ?? ''}`}
            className="flex items-center justify-between gap-2 text-sm"
          >
            <span className="min-w-0 truncate">
              {unit.productName}
              {unit.variantName ? ` — ${unit.variantName}` : ''}
            </span>
            <Badge variant={unit.available === 0 ? 'destructive' : 'secondary'}>
              sisa {unit.available} / min {unit.minStock}
            </Badge>
          </div>
        ))}
        {units.length > 10 && (
          <p className="text-xs text-muted-foreground">dan {units.length - 10} unit lain.</p>
        )}
        <Button asChild variant="outline" size="sm">
          <Link href="/dashboard?view=products">Lihat Produk</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
