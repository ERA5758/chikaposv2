'use client';

import * as React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { useDashboard } from '@/contexts/dashboard-context';
import { productVariants, sellableUnit } from '@/lib/pricing';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Printer, Search } from 'lucide-react';

// Cetak label produk/varian: nama, harga, dan QR berisi barcode/SKU
// (scan kasir membaca kode yang sama). Pilih unit + jumlah salinan,
// lalu cetak lembar labelnya.
type LabelUnit = {
  key: string;
  label: string;
  code: string;
  price: number;
};

export default function Labels() {
  const { dashboardData } = useDashboard();
  const products = React.useMemo(() => dashboardData?.products ?? [], [dashboardData]);
  const [search, setSearch] = React.useState('');
  const [copies, setCopies] = React.useState<Record<string, number>>({});

  const units = React.useMemo<LabelUnit[]>(() => {
    const rows: LabelUnit[] = [];
    for (const product of products) {
      const variants = productVariants(product);
      if (variants.length > 0) {
        for (const variant of variants) {
          const unit = sellableUnit(product, variant.id);
          if (!unit) continue;
          rows.push({
            key: `${product.id}::${variant.id}`,
            label: unit.displayName,
            code: unit.barcode || unit.sku,
            price: unit.price,
          });
        }
      } else {
        const unit = sellableUnit(product, null);
        if (!unit) continue;
        rows.push({
          key: product.id,
          label: unit.displayName,
          code: unit.barcode || unit.sku,
          price: unit.price,
        });
      }
    }
    return rows;
  }, [products]);

  const needle = search.trim().toLowerCase();
  const visible = units.filter(
    (unit) =>
      !needle ||
      unit.label.toLowerCase().includes(needle) ||
      unit.code.toLowerCase().includes(needle),
  );
  const selected = units.filter((unit) => (copies[unit.key] ?? 0) > 0);
  const totalLabels = selected.reduce((sum, unit) => sum + (copies[unit.key] ?? 0), 0);

  const handlePrint = () => {
    const printableArea = document.querySelector('.printable-area');
    const sheet = document.getElementById('label-sheet');
    if (!printableArea || !sheet) return;
    printableArea.innerHTML = sheet.innerHTML;
    window.print();
  };

  return (
    <div className="space-y-4">
      <Card className="non-printable">
        <CardHeader>
          <CardTitle className="font-headline tracking-wider">Cetak Label Barcode</CardTitle>
          <CardDescription>
            Atur jumlah salinan per produk/varian. QR label berisi barcode/SKU yang sama dengan
            yang dibaca scan kasir; unit tanpa barcode/SKU memakai namanya.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Cari produk/varian/barcode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8"
            />
          </div>
          <div className="max-h-[45svh] space-y-1 overflow-y-auto">
            {visible.map((unit) => (
              <div
                key={unit.key}
                className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{unit.label}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {unit.code || 'tanpa barcode/SKU'} · Rp {unit.price.toLocaleString('id-ID')}
                  </p>
                </div>
                <Label className="text-xs">Salinan</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  className="h-9 w-20 text-center"
                  value={copies[unit.key] ?? 0}
                  onChange={(e) =>
                    setCopies((prev) => ({
                      ...prev,
                      [unit.key]: Math.max(0, Math.min(100, Math.floor(Number(e.target.value) || 0))),
                    }))
                  }
                />
              </div>
            ))}
            {visible.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Tidak ada produk yang cocok.
              </p>
            )}
          </div>
          <Button disabled={totalLabels === 0} onClick={handlePrint} className="w-full sm:w-auto">
            <Printer className="mr-2 h-4 w-4" /> Cetak {totalLabels} Label
          </Button>
        </CardContent>
      </Card>

      {totalLabels > 0 && (
        <Card>
          <CardHeader className="non-printable">
            <CardTitle className="font-headline tracking-wider">Pratinjau Lembar Label</CardTitle>
          </CardHeader>
          <CardContent>
            <div id="label-sheet">
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                  gap: '8px',
                  background: '#fff',
                  color: '#000',
                  padding: '8px',
                }}
              >
                {selected.flatMap((unit) =>
                  Array.from({ length: copies[unit.key] ?? 0 }, (_, i) => (
                    <div
                      key={`${unit.key}-${i}`}
                      style={{
                        border: '1px dashed #999',
                        borderRadius: '6px',
                        padding: '8px',
                        textAlign: 'center',
                        fontFamily: 'sans-serif',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'center' }}>
                        <QRCodeSVG value={unit.code || unit.label} size={72} />
                      </div>
                      <div style={{ fontSize: '12px', fontWeight: 600, marginTop: '4px' }}>
                        {unit.label}
                      </div>
                      <div style={{ fontSize: '11px' }}>{unit.code || '-'}</div>
                      <div style={{ fontSize: '13px', fontWeight: 700 }}>
                        Rp {unit.price.toLocaleString('id-ID')}
                      </div>
                    </div>
                  )),
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
