'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PlusCircle, Trash2 } from 'lucide-react';
import type { MemberPrices, ProductVariant, WholesaleTier } from '@/lib/pricing';

// Editor varian + harga grosir/member untuk form produk (nyaman HP:
// kartu bertumpuk, input dua kolom). Nilai divalidasi ulang di server
// (API /api/products); komponen ini hanya mengelola drafnya.

export type PricingDraft = {
  wholesaleTiers: WholesaleTier[];
  memberPrices: MemberPrices;
};

function NumberInput({
  label,
  value,
  onChange,
  placeholder,
  min = 0,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  min?: number;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value;
          onChange(raw === '' ? undefined : Number(raw));
        }}
        onFocus={(e) => e.target.select()}
      />
    </div>
  );
}

export function PricingFields({
  value,
  onChange,
}: {
  value: PricingDraft;
  onChange: (value: PricingDraft) => void;
}) {
  const tiers = value.wholesaleTiers ?? [];
  const memberPrices = value.memberPrices ?? {};

  const setTier = (index: number, patch: Partial<WholesaleTier>) => {
    onChange({
      ...value,
      wholesaleTiers: tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)),
    });
  };
  const setMember = (tier: keyof MemberPrices, price: number | undefined) => {
    const next = { ...memberPrices };
    if (price === undefined || Number.isNaN(price)) delete next[tier];
    else next[tier] = price;
    onChange({ ...value, memberPrices: next });
  };

  return (
    <div className="space-y-3 rounded-md border border-dashed p-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-semibold">Harga grosir (qty minimum → harga satuan)</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={tiers.length >= 10}
            onClick={() =>
              onChange({
                ...value,
                wholesaleTiers: [...tiers, { minQty: 10, price: 0 }],
              })
            }
          >
            <PlusCircle className="mr-1 h-3.5 w-3.5" /> Tingkat
          </Button>
        </div>
        {tiers.length === 0 && (
          <p className="text-xs text-muted-foreground">Belum ada harga grosir.</p>
        )}
        {tiers.map((tier, index) => (
          <div key={index} className="flex items-end gap-2">
            <div className="flex-1">
              <NumberInput
                label="Min. qty"
                min={2}
                value={tier.minQty}
                onChange={(v) => setTier(index, { minQty: v ?? 0 })}
              />
            </div>
            <div className="flex-[2]">
              <NumberInput
                label="Harga satuan (Rp)"
                value={tier.price}
                onChange={(v) => setTier(index, { price: v ?? 0 })}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Hapus tingkat grosir"
              onClick={() =>
                onChange({ ...value, wholesaleTiers: tiers.filter((_, i) => i !== index) })
              }
            >
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <Label className="text-xs font-semibold">
          Harga member per tier (kosong = tidak ada; tier atas mewarisi tier bawahnya)
        </Label>
        <div className="grid grid-cols-3 gap-2">
          <NumberInput
            label="Bronze"
            value={memberPrices.Bronze}
            onChange={(v) => setMember('Bronze', v)}
            placeholder="-"
          />
          <NumberInput
            label="Silver"
            value={memberPrices.Silver}
            onChange={(v) => setMember('Silver', v)}
            placeholder="-"
          />
          <NumberInput
            label="Gold"
            value={memberPrices.Gold}
            onChange={(v) => setMember('Gold', v)}
            placeholder="-"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Kasir/katalog memakai yang termurah antara grosir dan member, tidak ditumpuk.
        </p>
      </div>
    </div>
  );
}

function newVariantId(): string {
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function VariantsEditor({
  variants,
  onChange,
}: {
  variants: ProductVariant[];
  onChange: (variants: ProductVariant[]) => void;
}) {
  const setVariant = (index: number, patch: Partial<ProductVariant>) => {
    onChange(variants.map((variant, i) => (i === index ? { ...variant, ...patch } : variant)));
  };

  return (
    <div className="space-y-3">
      {variants.map((variant, index) => (
        <div key={variant.id} className="space-y-3 rounded-md border p-3">
          <div className="flex items-center justify-between gap-2">
            <Label className="font-semibold">Varian {index + 1}</Label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onChange(variants.filter((_, i) => i !== index))}
            >
              <Trash2 className="mr-1 h-4 w-4 text-destructive" /> Hapus
            </Button>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Nama varian (mis. Ukuran L — Hitam)</Label>
            <Input
              value={variant.name}
              onChange={(e) => setVariant(index, { name: e.target.value })}
              placeholder="Ukuran / warna / tipe"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">SKU</Label>
              <Input
                value={variant.sku ?? ''}
                onChange={(e) => setVariant(index, { sku: e.target.value })}
                placeholder="SKU varian"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Barcode</Label>
              <Input
                value={variant.barcode ?? ''}
                onChange={(e) => setVariant(index, { barcode: e.target.value })}
                placeholder="899..."
              />
            </div>
            <NumberInput
              label="Harga jual (Rp)"
              value={variant.price}
              onChange={(v) => setVariant(index, { price: v ?? 0 })}
            />
            <NumberInput
              label={
                (variant.reservedStock ?? 0) > 0
                  ? `Stok fisik (direservasi ${variant.reservedStock})`
                  : 'Stok fisik'
              }
              value={variant.stock}
              onChange={(v) => setVariant(index, { stock: v ?? 0 })}
            />
            <NumberInput
              label="Stok minimum (peringatan menipis)"
              value={variant.minStock}
              placeholder="0 = tidak dipantau"
              onChange={(v) => setVariant(index, { minStock: v ?? 0 })}
            />
            <NumberInput
              label="Harga modal (Rp, admin)"
              value={variant.costPrice}
              placeholder="Terisi otomatis dari pembelian"
              onChange={(v) => setVariant(index, { costPrice: v })}
            />
          </div>
          <PricingFields
            value={{
              wholesaleTiers: variant.wholesaleTiers ?? [],
              memberPrices: variant.memberPrices ?? {},
            }}
            onChange={(pricing) => setVariant(index, pricing)}
          />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={variants.length >= 50}
        onClick={() =>
          onChange([
            ...variants,
            {
              id: newVariantId(),
              name: '',
              sku: '',
              barcode: '',
              price: 0,
              stock: 0,
              reservedStock: 0,
              wholesaleTiers: [],
              memberPrices: {},
            },
          ])
        }
      >
        <PlusCircle className="mr-2 h-4 w-4" /> Tambah Varian
      </Button>
    </div>
  );
}
