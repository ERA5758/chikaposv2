

'use client';

import * as React from 'react';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Product, Customer, CartItem, Transaction, ProductVariant } from '@/lib/types';
import {
  Search,
  PlusCircle,
  MinusCircle,
  XCircle,
  UserPlus,
  Crown,
  Sparkles,
  Percent,
  ScanBarcode,
  Gift,
  Coins,
  Armchair,
  Bell,
  PackageX,
  CreditCard,
  ClipboardCheck,
  HandCoins,
  MessageSquare,
  PauseCircle,
  Package,
} from 'lucide-react';
import Image from 'next/image';
import { Separator } from '@/components/ui/separator';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { LoyaltyRecommendation } from '@/components/dashboard/loyalty-recommendation';
import { QrisPaymentCode } from '@/components/qris-payment-code';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { AddCustomerForm } from '@/components/dashboard/add-customer-form';
import { Combobox } from '@/components/ui/combobox';
import { BarcodeScanner } from '@/components/dashboard/barcode-scanner';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { paidAmountOf, remainingAmountOf } from '@/lib/pending-order';
import {
  cartLineKey,
  findByBarcode,
  hasVariants,
  priceSourceLabel,
  productAvailableStock,
  productDisplayPrice,
  resolveUnitPrice,
  sellableUnit,
} from '@/lib/pricing';
import { Badge } from '@/components/ui/badge';
import { createHoldOrder, pendingOrderAction, posCheckout } from '@/lib/pending-order-client';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/auth-context';
import { useDashboard } from '@/contexts/dashboard-context';
import { useSearchParams, useRouter } from 'next/navigation';
import { Switch } from '@/components/ui/switch';
import type { PointEarningSettings } from '@/lib/types';
import { Textarea } from '@/components/ui/textarea';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { CashierShift } from '@/lib/types';
import { CashTenderInput, cashTenderSufficient } from '@/components/dashboard/cash-tender-input';
import { lowStockUnits } from '@/lib/cashier';
import { AlertTriangle, Clock } from 'lucide-react';


type POSProps = {
  onPrintRequest: (transaction: Transaction) => void;
};

// Baris keranjang kasir; snapshot = harga pending order yang
// dijanjikan ke pelanggan (tidak dihitung ulang grosir/member).
type POSCartItem = CartItem & { snapshot?: boolean };

function NoteDialog({ open, onOpenChange, note, onSave }: { open: boolean, onOpenChange: (open: boolean) => void, note: string, onSave: (newNote: string) => void }) {
    const [currentNote, setCurrentNote] = React.useState(note);

    React.useEffect(() => {
        if(open) {
            setCurrentNote(note);
        }
    }, [open, note]);

    const handleSave = () => {
        onSave(currentNote);
        onOpenChange(false);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Tambah Catatan</DialogTitle>
                </DialogHeader>
                <Textarea 
                    value={currentNote}
                    onChange={(e) => setCurrentNote(e.target.value)}
                    placeholder="Contoh: warna hitam ukuran L, bungkus kado, dll."
                    rows={4}
                />
                <DialogFooter>
                    <Button onClick={handleSave}>Simpan Catatan</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}


// Gambar produk kasir: area tetap 4:3, foto mengisi penuh
// (object-cover), dan placeholder rapi bila foto kosong/gagal
// dimuat — bukan ikon gambar rusak + teks alt besar.
function ProductImage({ src, name }: { src?: string | null; name: string }) {
  const [failed, setFailed] = React.useState(false);
  if (!src || failed) {
    return (
      <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1 bg-muted text-muted-foreground">
        <Package className="h-8 w-8 opacity-50" />
        <span className="px-2 text-center text-[11px] font-medium leading-tight">{name}</span>
      </div>
    );
  }
  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
      <Image
        src={src}
        alt={name}
        fill
        sizes="(max-width: 640px) 50vw, 200px"
        className="object-cover transition-transform duration-300 group-hover:scale-105"
        unoptimized
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export default function POS({ onPrintRequest }: POSProps) {
  const { currentUser, activeStore, pradanaTokenBalance, refreshPradanaTokenBalance } = useAuth();
  const { dashboardData, isLoading, refreshData } = useDashboard();
  const { products, customers, feeSettings } = dashboardData;
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  
  const [isProcessingCheckout, setIsProcessingCheckout] = React.useState(false);
  const [cart, setCart] = React.useState<POSCartItem[]>([]);
  const [variantPickerProduct, setVariantPickerProduct] = React.useState<Product | null>(null);
  const [selectedCustomer, setSelectedCustomer] = React.useState<Customer | undefined>(undefined);
  const [searchTerm, setSearchTerm] = React.useState('');
  const [paymentMethod, setPaymentMethod] = React.useState<'Cash' | 'Card' | 'QRIS'>('Cash');
  const [isMemberDialogOpen, setIsMemberDialogOpen] = React.useState(false);
  const [isScannerOpen, setIsScannerOpen] = React.useState(false);
  const [discountType, setDiscountType] = React.useState<'percent' | 'nominal'>('percent');
  const [discountValue, setDiscountValue] = React.useState(0);
  const [pointsToRedeem, setPointsToRedeem] = React.useState(0);
  const [isCheckoutConfirmationOpen, setIsCheckoutConfirmationOpen] = React.useState(false);
  const [noteProduct, setNoteProduct] = React.useState<POSCartItem | null>(null);
  const [isHoldDialogOpen, setIsHoldDialogOpen] = React.useState(false);
  const [holdName, setHoldName] = React.useState('');
  const [holdPhone, setHoldPhone] = React.useState('');
  const [holdDelivery, setHoldDelivery] = React.useState<'Ambil Sendiri' | 'Dikirim Toko'>('Ambil Sendiri');
  const [holdNotes, setHoldNotes] = React.useState('');
  const [holdExpiryDays, setHoldExpiryDays] = React.useState('3');
  const [isHolding, setIsHolding] = React.useState(false);
  const [cashReceived, setCashReceived] = React.useState('');
  const [myOpenShift, setMyOpenShift] = React.useState<CashierShift | null>(null);

  // Shift terbuka kasir ini (untuk banner + kepastian ikatan uang).
  React.useEffect(() => {
    if (!activeStore || !currentUser) return;
    return onSnapshot(
      query(
        collection(db, 'stores', activeStore.id, 'cashierShifts'),
        where('cashierUid', '==', currentUser.id),
      ),
      (snap) => {
        const open = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }) as CashierShift)
          .find((shift) => shift.status === 'terbuka');
        setMyOpenShift(open ?? null);
      },
      (error) => console.error('Gagal memuat shift kasir:', error),
    );
  }, [activeStore, currentUser]);

  // This ref helps us track if we've already loaded a pending order
  const processedPendingOrderId = React.useRef<string | null>(null);
  const pendingOrderIdParam = searchParams.get('pendingOrderId');
  const activePendingOrder = pendingOrderIdParam
    ? dashboardData.pendingOrders.find(p => p.id === pendingOrderIdParam)
    : undefined;
  const pendingPaidAmount = activePendingOrder ? paidAmountOf(activePendingOrder) : 0;

  // Stok yang boleh masuk keranjang per unit jual (varian/produk):
  // tersedia (fisik - reservasi), ditambah reservasi milik pending
  // yang sedang dilunasi ini untuk unit yang sama.
  const cartStockLimit = React.useCallback((product: Product, variantId?: string | null) => {
    const unit = sellableUnit(product, variantId ?? null);
    if (!unit) return 0;
    let limit = unit.available;
    if (activePendingOrder?.stockReserved) {
      const pendingQty = activePendingOrder.items
        .filter(i => cartLineKey(i.productId, i.variantId ?? null) === cartLineKey(product.id, variantId ?? null))
        .reduce((sum, i) => sum + i.quantity, 0);
      limit += Math.min(unit.reservedStock, pendingQty);
    }
    return limit;
  }, [activePendingOrder]);
  
  // Effect to load pending order if ID is present in URL
  React.useEffect(() => {
    const pendingOrderId = searchParams.get('pendingOrderId');
    const order = dashboardData.pendingOrders.find(p => p.id === pendingOrderId);
    
    // Only process if the order exists and hasn't been processed yet
    if (order && processedPendingOrderId.current !== pendingOrderId) {
        // Klaim transaksional: kasir kedua yang membuka pesanan yang
        // sama ditolak server.
        pendingOrderAction(order.id, { action: 'claim' }).catch((error) => {
            toast({
                variant: 'destructive',
                title: 'Pesanan Sedang Diproses Kasir Lain',
                description: (error as Error).message,
            });
        });
        setCart(order.items.map(item => ({ ...item, snapshot: true })));
        setSelectedCustomer(order.customer);
        toast({
            title: "Pesanan Dimuat",
            description: `Pesanan dari ${order.customer.name} siap diproses.`,
        });
        processedPendingOrderId.current = pendingOrderId;
    }
  }, [searchParams, dashboardData.pendingOrders, toast]);


  const customerOptions = (customers || []).map((c) => ({
    value: c.id,
    label: c.name,
  }));

  const addToCart = (product: Product, variant?: ProductVariant) => {
    if (!activeStore) return;
    if (hasVariants(product) && !variant) {
      setVariantPickerProduct(product);
      return;
    }
    const unit = sellableUnit(product, variant?.id ?? null);
    if (!unit) return;
    const stockInStore = cartStockLimit(product, variant?.id ?? null);
    const key = cartLineKey(product.id, variant?.id ?? null);

    if (stockInStore === 0) {
      toast({
        variant: 'destructive',
        title: 'Stok Habis',
        description: `${unit.displayName} saat ini stoknya habis di toko ini.`,
      });
      return;
    }
    setCart((prevCart) => {
      const existingItem = prevCart.find(
        (item) => cartLineKey(item.productId, item.variantId ?? null) === key
      );
      if (existingItem) {
        if (existingItem.quantity >= stockInStore) {
          toast({
            variant: 'destructive',
            title: 'Batas Stok Tercapai',
            description: `Hanya ${stockInStore} unit ${unit.displayName} yang tersedia.`,
          });
          return prevCart;
        }
        return prevCart.map((item) =>
          cartLineKey(item.productId, item.variantId ?? null) === key
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [
        ...prevCart,
        {
          productId: product.id,
          productName: unit.displayName,
          ...(unit.variantId ? { variantId: unit.variantId, variantName: unit.variantName ?? '' } : {}),
          ...(unit.sku ? { sku: unit.sku } : {}),
          quantity: 1,
          price: unit.price,
          normalPrice: unit.price,
          notes: '',
        },
      ];
    });
    setVariantPickerProduct(null);
  };

  const updateQuantity = (key: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(key);
      return;
    }
    if (!activeStore) return;

    const line = cart.find(item => cartLineKey(item.productId, item.variantId ?? null) === key);
    const product = line ? products.find(p => p.id === line.productId) : undefined;
    const stockInStore = product ? cartStockLimit(product, line?.variantId ?? null) : 0;

    if (product && line && quantity > stockInStore) {
      toast({
        variant: 'destructive',
        title: 'Batas Stok Tercapai',
        description: `Hanya ${stockInStore} unit ${line.productName} yang tersedia.`,
      });
      setCart((prevCart) =>
        prevCart.map((item) =>
          cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, quantity: stockInStore } : item
        )
      );
      return;
    }

    setCart((prevCart) =>
      prevCart.map((item) =>
        cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, quantity } : item
      )
    );
  };

  const removeFromCart = (key: string) => {
    setCart((prevCart) =>
      prevCart.filter((item) => cartLineKey(item.productId, item.variantId ?? null) !== key)
    );
  };

  const handleBarcodeScanned = (barcode: string) => {
    // Barcode/SKU varian langsung memasukkan varian itu; barcode
    // produk bervarian membuka pemilih varian.
    const match = findByBarcode(products, barcode);
    if (match?.variant) {
      addToCart(match.product, match.variant);
      toast({
        title: 'Varian Ditambahkan!',
        description: `${match.product.name} — ${match.variant.name} telah ditambahkan ke keranjang.`,
      });
      setIsScannerOpen(false);
    } else if (match) {
      addToCart(match.product);
      toast({
        title: hasVariants(match.product) ? 'Pilih Varian' : 'Produk Ditambahkan!',
        description: hasVariants(match.product)
          ? `${match.product.name} punya varian; pilih variannya.`
          : `${match.product.name} telah ditambahkan ke keranjang.`,
      });
      setIsScannerOpen(false);
    } else {
      toast({
        variant: 'destructive',
        title: 'Produk Tidak Ditemukan',
        description: `Tidak ada produk/varian dengan barcode: ${barcode}`,
      });
    }
  };
  
  const handleNoteSave = (key: string, newNote: string) => {
    setCart(currentCart =>
        currentCart.map(item =>
            cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, notes: newNote } : item
        )
    );
  };

  // Harga tampil keranjang: grosir/member termurah menurut qty +
  // tier pelanggan terpilih; baris snapshot pending tetap harga
  // saat pesan. Server menghitung ulang dengan aturan yang sama.
  const pricedCart = React.useMemo(() => cart.map((item) => {
    if (item.snapshot) {
      return { ...item, priceSource: 'snapshot' as const, normalPrice: item.normalPrice ?? item.price };
    }
    const product = products.find(p => p.id === item.productId);
    const unit = product ? sellableUnit(product, item.variantId ?? null) : null;
    if (!unit) return item;
    const resolved = resolveUnitPrice({
      normalPrice: unit.price,
      wholesaleTiers: unit.wholesaleTiers,
      memberPrices: unit.memberPrices,
      quantity: item.quantity,
      memberTier: selectedCustomer?.memberTier ?? null,
    });
    return { ...item, price: resolved.price, normalPrice: resolved.normalPrice, priceSource: resolved.source };
  }), [cart, products, selectedCustomer]);

  const { subtotal, discountAmount, taxAmount, serviceFeeAmount, totalAmount } = React.useMemo(() => {
    const currentSubtotal = pricedCart.reduce(
      (total, item) => total + item.price * item.quantity,
      0
    );

    const currentDiscountAmount =
      discountType === 'percent'
        ? (currentSubtotal * discountValue) / 100
        : discountValue;

    const subtotalAfterDiscount = currentSubtotal - currentDiscountAmount;

    const taxRate = activeStore?.financialSettings?.taxPercentage ?? 0;
    const serviceRate = activeStore?.financialSettings?.serviceFeePercentage ?? 0;
        
    const currentTaxAmount = subtotalAfterDiscount * (taxRate / 100);
    const currentServiceFeeAmount = subtotalAfterDiscount * (serviceRate / 100);

    const currentTotalAmount = Math.max(0, subtotalAfterDiscount + currentTaxAmount + currentServiceFeeAmount);

    return {
      subtotal: currentSubtotal,
      discountAmount: currentDiscountAmount,
      taxAmount: currentTaxAmount,
      serviceFeeAmount: currentServiceFeeAmount,
      totalAmount: currentTotalAmount,
    };
  }, [pricedCart, discountType, discountValue, activeStore?.financialSettings]);

  const pointSettings = activeStore?.pointEarningSettings || { rpPerPoint: 10000 };
  const pointsEarned = (selectedCustomer && pointSettings.rpPerPoint > 0)
    ? Math.floor(totalAmount / pointSettings.rpPerPoint)
    : 0;

  // Yang dibayar sekarang: sisa pelunasan pending atau total penuh.
  const amountDueNow = Math.round(
    activePendingOrder ? Math.max(0, totalAmount - pendingPaidAmount) : totalAmount,
  );
  const lowStock = React.useMemo(() => lowStockUnits(products || []), [products]);

  const transactionFee = React.useMemo(() => {
    if (!feeSettings) return 0;

    const feeFromPercentage = totalAmount * feeSettings.feePercentage;
    const feeCappedAtMin = Math.max(feeFromPercentage, feeSettings.minFeeRp);
    const feeCappedAtMax = Math.min(feeCappedAtMin, feeSettings.maxFeeRp);
    return feeCappedAtMax / feeSettings.tokenValueRp;
  }, [totalAmount, feeSettings]);

  const handlePointsRedeemChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = Number(e.target.value);
    if (value < 0) value = 0;
    if (selectedCustomer && value > selectedCustomer.loyaltyPoints) {
      value = selectedCustomer.loyaltyPoints;
      toast({
        variant: 'destructive',
        title: 'Poin Tidak Cukup',
        description: `Pelanggan hanya memiliki ${selectedCustomer.loyaltyPoints} poin.`,
      });
    }
    setPointsToRedeem(value);
  }

  const filteredProducts = (products || []).filter((product) => {
    const needle = searchTerm.toLowerCase();
    return (
      product.name.toLowerCase().includes(needle) ||
      (product.attributes.barcode ?? '').toLowerCase().includes(needle) ||
      (product.variants ?? []).some(
        (variant) =>
          variant.name.toLowerCase().includes(needle) ||
          (variant.sku ?? '').toLowerCase().includes(needle) ||
          (variant.barcode ?? '').toLowerCase().includes(needle),
      )
    );
  });

  const handleCheckout = async () => {
    setIsCheckoutConfirmationOpen(false);
    if (cart.length === 0) {
      toast({ variant: 'destructive', title: 'Keranjang Kosong', description: 'Silakan tambahkan produk ke keranjang.' });
      return;
    }
    if (!currentUser || !activeStore) {
      toast({ variant: 'destructive', title: 'Sesi Tidak Valid', description: 'Data staff atau toko tidak ditemukan.' });
      return;
    }
    if (pradanaTokenBalance < transactionFee) {
      toast({
        variant: 'destructive',
        title: 'Saldo Token Tidak Cukup',
        description: `Transaksi ini memerlukan ${transactionFee.toFixed(2)} token, tetapi saldo toko Anda hanya ${pradanaTokenBalance.toFixed(2)}. Silakan top up.`
      });
      return;
    }

    setIsProcessingCheckout(true);
    try {
      // Checkout di server: harga/stok/token/poin dihitung ulang,
      // pelunasan pending atomik dengan pelepasan reservasi dan
      // status Selesai. DP tidak dihitung ulang sebagai pendapatan.
      const result = await posCheckout({
        storeId: activeStore.id,
        cart: cart.map(item => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity, notes: item.notes })),
        customerId: selectedCustomer?.id,
        customerName: selectedCustomer?.name,
        discountType,
        discountValue,
        pointsToRedeem,
        paymentMethod,
        pendingOrderId: pendingOrderIdParam ?? undefined,
        cashReceived:
          paymentMethod === 'Cash' ? Number(cashReceived.replace(/\D/g, '')) || 0 : undefined,
      });
      const finalTransactionData = result.transaction as Transaction;
      toast({
        title: "Transaksi Berhasil!",
        description: activePendingOrder
          ? `Pesanan ${activePendingOrder.orderCode ?? ''} lunas. Sisa yang dibayar Rp ${(finalTransactionData.settlementAmount ?? totalAmount).toLocaleString('id-ID')}.`
          : "Transaksi telah disimpan dan stok produk diperbarui.",
      });
      onPrintRequest(finalTransactionData);
      refreshPradanaTokenBalance();
      setCart([]);
      setDiscountValue(0);
      setPointsToRedeem(0);
      setCashReceived('');
      setSelectedCustomer(undefined);
      processedPendingOrderId.current = null;
      refreshData();
      router.push('/dashboard?view=transactions');
    } catch (error) {
      console.error("Checkout failed:", error);
      toast({ variant: 'destructive', title: 'Checkout Gagal', description: (error as Error).message });
    } finally {
      setIsProcessingCheckout(false);
    }
  }

  const handleHoldOrder = async () => {
    if (!activeStore || cart.length === 0) return;
    const name = (holdName || selectedCustomer?.name || '').trim();
    const phone = (holdPhone || selectedCustomer?.phone || '').trim();
    if (!name || !phone) {
      toast({ variant: 'destructive', title: 'Nama dan No. WhatsApp wajib diisi untuk hold order.' });
      return;
    }
    setIsHolding(true);
    try {
      const result = await createHoldOrder({
        storeId: activeStore.id,
        customer: { name, phone, address: selectedCustomer?.address },
        customerId: selectedCustomer?.id,
        cart: cart.map(item => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity, notes: item.notes })),
        deliveryMethod: holdDelivery,
        notes: holdNotes,
        expiryDays: Number(holdExpiryDays) || undefined,
      });
      toast({
        title: `Pesanan ditahan (${result.orderCode})`,
        description: `Stok direservasi sampai ${new Date(result.expiresAt).toLocaleDateString('id-ID')}. Muncul di daftar Pesanan Tertunda.`,
      });
      setIsHoldDialogOpen(false);
      setCart([]);
      setDiscountValue(0);
      setPointsToRedeem(0);
      setSelectedCustomer(undefined);
      setHoldName(''); setHoldPhone(''); setHoldNotes('');
      refreshData();
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal Menahan Pesanan', description: (error as Error).message });
    } finally {
      setIsHolding(false);
    }
  }

  const handleCustomerAdded = () => {
    refreshData();
  }


  return (
    <>
      <div className="grid w-full min-w-0 max-w-full flex-1 items-start gap-4 lg:grid-cols-3 xl:grid-cols-5 non-printable [&>*]:min-w-0">
        <div className="min-w-0 max-w-full lg:col-span-2 xl:col-span-3">
          <Card className="min-w-0 max-w-full overflow-hidden">
            <CardHeader className="border-b">
              <div className="relative flex items-center gap-2">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="search"
                  placeholder="Cari produk..."
                  className="w-full rounded-lg bg-secondary pl-8"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
                <Button variant="outline" size="icon" onClick={() => setIsScannerOpen(true)}>
                  <ScanBarcode className="h-4 w-4" />
                  <span className="sr-only">Scan Barcode</span>
                </Button>
              </div>
            </CardHeader>
            <ScrollArea className="h-[calc(100vh-220px)] w-full max-w-full">
              <CardContent className="p-3 sm:p-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4 gap-2.5 sm:gap-3 [&>*]:min-w-0">
                  {isLoading ? (
                    Array.from({ length: 12 }).map((_, i) => (
                      <Skeleton key={i} className="aspect-square w-full rounded-lg" />
                    ))
                  ) : filteredProducts.map((product) => {
                    const stockInStore = hasVariants(product)
                      ? (product.variants ?? []).reduce((sum, v) => sum + cartStockLimit(product, v.id), 0)
                      : cartStockLimit(product);
                    const isOutOfStock = stockInStore === 0;
                    return (
                      <Card
                        key={product.id}
                        className={cn(
                          "min-w-0 overflow-hidden cursor-pointer group relative transition-all",
                          isOutOfStock ? "pointer-events-none" : "hover:shadow-md hover:-translate-y-1"
                        )}
                        onClick={() => addToCart(product)}
                      >
                        <div className="relative">
                          <ProductImage src={product.imageUrl} name={product.name} />
                          {isOutOfStock && (
                            <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                              <div className="text-center text-white">
                                <PackageX className="mx-auto h-8 w-8" />
                                <p className="font-bold">Stok Habis</p>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="p-2.5 sm:p-3">
                          <h3 className="line-clamp-2 min-h-10 break-words font-semibold text-sm leading-snug">{product.name}</h3>
                          <p className="mt-0.5 text-sm font-bold text-primary">
                            {hasVariants(product) ? 'mulai ' : ''}Rp {productDisplayPrice(product).toLocaleString('id-ID')}
                          </p>
                          {hasVariants(product) && (
                            <Badge variant="secondary" className="mt-1">{product.variants!.length} varian • stok {productAvailableStock(product)}</Badge>
                          )}
                          {lowStock.some((unit) => unit.productId === product.id) && (
                            <Badge variant="destructive" className="mt-1">
                              <AlertTriangle className="mr-1 h-3 w-3" /> Stok menipis
                            </Badge>
                          )}
                        </div>
                      </Card>
                    )
                  })}
                </div>
              </CardContent>
            </ScrollArea>
          </Card>
        </div>
        <div className="min-w-0 max-w-full xl:col-span-2">
          <Card className="min-w-0 max-w-full overflow-hidden">
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">
                {activePendingOrder ? `Pelunasan ${activePendingOrder.orderCode ?? 'Pesanan Tertunda'}` : 'Pesanan Baru'}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {myOpenShift ? (
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
                  <Clock className="mr-1 inline h-4 w-4" />
                  Shift terbuka sejak {new Date(myOpenShift.openedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} — uang transaksi ini terikat shift Anda.
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  <span>
                    <AlertTriangle className="mr-1 inline h-4 w-4" />
                    {activeStore?.shiftSettings?.requireShift
                      ? 'Shift belum dibuka — transaksi uang akan ditolak server.'
                      : 'Shift belum dibuka — uang transaksi tidak terikat shift.'}
                  </span>
                  <Button size="sm" variant="outline" onClick={() => router.push('/dashboard?view=shifts')}>
                    Buka Shift
                  </Button>
                </div>
              )}
              {activePendingOrder && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-1">
                  <p className="font-semibold">Pending order {activePendingOrder.orderCode} • {activePendingOrder.status}</p>
                  <p>Total pesanan Rp {activePendingOrder.totalAmount.toLocaleString('id-ID')}
                    {pendingPaidAmount > 0 && <> • DP sudah masuk Rp {pendingPaidAmount.toLocaleString('id-ID')} • <span className="font-semibold">Sisa Rp {remainingAmountOf(activePendingOrder).toLocaleString('id-ID')}</span></>}
                  </p>
                  {activePendingOrder.expiresAt && (
                    <p className="text-muted-foreground">Tenggat ambil {new Date(activePendingOrder.expiresAt).toLocaleString('id-ID')}</p>
                  )}
                </div>
              )}
              <div className="grid grid-cols-1 gap-2">
                <div className="flex items-center gap-2">
                  <Combobox
                    options={customerOptions}
                    value={selectedCustomer?.id}
                    onValueChange={(value) => {
                      setSelectedCustomer((customers || []).find((c) => c.id === value));
                      setPointsToRedeem(0); // Reset points when customer changes
                    }}
                    placeholder="Cari pelanggan..."
                    searchPlaceholder="Cari nama pelanggan..."
                    notFoundText="Pelanggan tidak ditemukan."
                  />
                  <Dialog open={isMemberDialogOpen} onOpenChange={setIsMemberDialogOpen}>
                    <DialogTrigger asChild>
                      <Button variant="outline" size="icon">
                        <UserPlus className="h-4 w-4" />
                      </Button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-[425px]">
                      <DialogHeader>
                        <DialogTitle className="font-headline tracking-wider">
                          Daftar Pelanggan Baru
                        </DialogTitle>
                        <DialogDescription>
                          Tambahkan pelanggan baru ke dalam sistem.
                        </DialogDescription>
                      </DialogHeader>
                      <AddCustomerForm setDialogOpen={setIsMemberDialogOpen} onCustomerAdded={handleCustomerAdded} />
                    </DialogContent>
                  </Dialog>
                </div>
              </div>

              {selectedCustomer && (
                <div className="flex items-center justify-between rounded-lg border bg-card p-3">
                  <div className="flex items-center gap-3">
                    <Avatar className="h-10 w-10">
                      <AvatarImage src={selectedCustomer.avatarUrl} />
                      <AvatarFallback>
                        {selectedCustomer.name.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <p className="font-semibold">{selectedCustomer.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {selectedCustomer.phone}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="flex items-center gap-1 font-semibold text-primary">
                      <Crown className="h-4 w-4" />
                      <span>{selectedCustomer.memberTier}</span>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {selectedCustomer.loyaltyPoints.toLocaleString('id-ID')} pts
                    </p>
                  </div>
                </div>
              )}

              <Separator />

              <ScrollArea className="h-[250px] w-full">
                <div className="space-y-4 pr-4">
                  {pricedCart.length > 0 ? (
                    pricedCart.map((item) => {
                      const key = cartLineKey(item.productId, item.variantId ?? null);
                      const sourceLabel = priceSourceLabel(item.priceSource);
                      return (
                      <div key={key} className="flex items-start gap-4">
                        <div className="flex-1">
                          <p className="font-medium">{item.productName}</p>
                          <p className="text-sm text-muted-foreground">
                            Rp {item.price.toLocaleString('id-ID')}
                            {(item.normalPrice ?? item.price) > item.price && (
                              <span className="ml-2 line-through">Rp {(item.normalPrice ?? 0).toLocaleString('id-ID')}</span>
                            )}
                            {sourceLabel && (
                              <Badge variant="secondary" className="ml-2">{sourceLabel}</Badge>
                            )}
                          </p>
                          {item.notes && (
                            <p className="text-xs text-muted-foreground italic pl-2 border-l-2 ml-2 my-1">
                                &quot;{item.notes}&quot;
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() =>
                              updateQuantity(key, item.quantity - 1)
                            }
                          >
                            <MinusCircle className="h-4 w-4" />
                          </Button>
                          <Input
                            type="number"
                            className="w-14 h-8 text-center"
                            value={item.quantity}
                            onChange={(e) => updateQuantity(key, parseInt(e.target.value) || 0)}
                            onFocus={(e) => e.target.select()}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() =>
                              updateQuantity(key, item.quantity + 1)
                            }
                          >
                            <PlusCircle className="h-4 w-4" />
                          </Button>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive/80 hover:text-destructive"
                          onClick={() => removeFromCart(key)}
                        >
                          <XCircle className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" onClick={() => setNoteProduct(item)}><MessageSquare className="h-4 w-4" /></Button>
                      </div>
                      );
                    })
                  ) : (
                    <div className="py-10 text-center text-sm text-muted-foreground">
                      Keranjang Anda kosong.
                    </div>
                  )}
                </div>
              </ScrollArea>
              <Separator />
              <div className="space-y-2">
                <div className="flex justify-between text-sm text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Coins className="h-4 w-4" /> Saldo Token Toko
                  </span>
                  <span>{pradanaTokenBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                <Separator className="my-1" />
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span>Rp {subtotal.toLocaleString('id-ID')}</span>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor='discount' className="flex items-center gap-1 text-muted-foreground"><Percent className="h-3 w-3" /> Diskon Manual</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="discount"
                      type="number"
                      value={discountValue}
                      onChange={(e) => setDiscountValue(Number(e.target.value))}
                      className="h-9"
                    />
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      value={discountType}
                      onValueChange={(value) => {
                        if (value) setDiscountType(value as 'percent' | 'nominal');
                      }}
                    >
                      <ToggleGroupItem value="percent" aria-label="Toggle percent" className="h-9">
                        %
                      </ToggleGroupItem>
                      <ToggleGroupItem value="nominal" aria-label="Toggle nominal" className="h-9">
                        Rp
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                </div>

                <div className="grid gap-2">
                  <Label htmlFor='redeem-points' className="flex items-center gap-1 text-muted-foreground"><Gift className="h-3 w-3" /> Tukar Poin</Label>
                  <Input
                    id="redeem-points"
                    type="number"
                    value={pointsToRedeem}
                    onChange={handlePointsRedeemChange}
                    className="h-9"
                    placeholder='0'
                    disabled={!selectedCustomer || selectedCustomer.loyaltyPoints === 0}
                  />
                </div>
                <div className="flex justify-between text-destructive">
                  <span>Diskon</span>
                  <span>- Rp {discountAmount.toLocaleString('id-ID')}</span>
                </div>
                {taxAmount > 0 && (
                  <div className="flex justify-between text-muted-foreground">
                    <span>Pajak ({activeStore?.financialSettings?.taxPercentage}%)</span>
                    <span>+ Rp {taxAmount.toLocaleString('id-ID')}</span>
                  </div>
                )}
                {serviceFeeAmount > 0 && (
                  <div className="flex justify-between text-muted-foreground">
                    <span>Biaya Layanan ({activeStore?.financialSettings?.serviceFeePercentage}%)</span>
                    <span>+ Rp {serviceFeeAmount.toLocaleString('id-ID')}</span>
                  </div>
                )}
                <div className="flex justify-between text-muted-foreground">
                  <span className="flex items-center gap-1"><Sparkles className="h-3 w-3" /> Poin Didapat</span>
                  <span>+ {pointsEarned.toLocaleString('id-ID')} pts</span>
                </div>
                <div className="flex justify-between text-destructive">
                  <span className="flex items-center gap-1"><Gift className="h-3 w-3" /> Poin Ditukar</span>
                  <span>- {pointsToRedeem.toLocaleString('id-ID')} pts</span>
                </div>
                {transactionFee > 0 && (
                  <div className="flex justify-between text-destructive">
                    <span className="flex items-center gap-1"><Coins className="h-3 w-3" /> Biaya Transaksi</span>
                    <span>- {transactionFee.toFixed(2)} Token</span>
                  </div>
                )}
                <Separator />
                <div className="flex justify-between text-lg font-bold">
                  <span>Total</span>
                  <span>Rp {totalAmount.toLocaleString('id-ID')}</span>
                </div>
                {activePendingOrder && pendingPaidAmount > 0 && (
                  <>
                    <div className="flex justify-between text-sm text-emerald-700">
                      <span>Sudah dibayar (DP)</span>
                      <span>- Rp {pendingPaidAmount.toLocaleString('id-ID')}</span>
                    </div>
                    <div className="flex justify-between text-base font-bold">
                      <span>Dibayar Sekarang (Sisa)</span>
                      <span>Rp {Math.max(0, totalAmount - pendingPaidAmount).toLocaleString('id-ID')}</span>
                    </div>
                  </>
                )}
              </div>

              {selectedCustomer && cart.length > 0 && feeSettings && (
                <LoyaltyRecommendation customer={selectedCustomer} totalPurchaseAmount={totalAmount} feeSettings={feeSettings} />
              )}
              
              <div className="space-y-2 pt-4">
                <div className="grid grid-cols-3 gap-2">
                    <Button variant={paymentMethod === 'Cash' ? 'default' : 'secondary'} onClick={() => setPaymentMethod('Cash')}>Tunai</Button>
                    <Button variant={paymentMethod === 'Card' ? 'default' : 'secondary'} onClick={() => setPaymentMethod('Card')}>Kartu</Button>
                    <Button variant={paymentMethod === 'QRIS' ? 'default' : 'secondary'} onClick={() => setPaymentMethod('QRIS')}>QRIS</Button>
                </div>
                {paymentMethod === 'QRIS' && cart.length > 0 && activeStore && (
                  <div className="rounded-md border p-3">
                    <QrisPaymentCode
                      qrisPayload={activeStore.qrisPayload}
                      qrisImageUrl={activeStore.qrisImageUrl}
                      amount={activePendingOrder ? Math.max(0, totalAmount - pendingPaidAmount) : totalAmount}
                      storeName={activeStore.name}
                      reference={activePendingOrder?.orderCode}
                      size={220}
                    />
                    <p className="mt-2 text-center text-xs text-muted-foreground">
                      {activePendingOrder && pendingPaidAmount > 0
                        ? 'QR sebesar sisa bayar setelah DP. Kasir tetap konfirmasi pembayaran diterima.'
                        : 'Kasir tetap konfirmasi pembayaran diterima sebelum menyelesaikan transaksi.'}
                    </p>
                  </div>
                )}
                {paymentMethod === 'Cash' && cart.length > 0 && (
                  <CashTenderInput
                    amountDue={amountDueNow}
                    value={cashReceived}
                    onChange={setCashReceived}
                  />
                )}
                {!activePendingOrder && (
                  <Button
                    size="lg"
                    variant="secondary"
                    className="w-full"
                    onClick={() => {
                      setHoldName(selectedCustomer?.name ?? '');
                      setHoldPhone(selectedCustomer?.phone ?? '');
                      setIsHoldDialogOpen(true);
                    }}
                    disabled={isProcessingCheckout || cart.length === 0}
                  >
                    <PauseCircle className="mr-2 h-5 w-5"/>
                    Tahan Pesanan (Pending Order)
                  </Button>
                )}
                <Button 
                    size="lg" 
                    className="w-full font-headline text-lg tracking-wider" 
                    onClick={() => setIsCheckoutConfirmationOpen(true)}
                    disabled={isProcessingCheckout || isLoading || cart.length === 0 || (paymentMethod === 'Cash' && !cashTenderSufficient(amountDueNow, cashReceived))}
                >
                    <CreditCard className="mr-2 h-5 w-5"/>
                    Proses Pembayaran & Selesaikan
                </Button>
              </div>

            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={isHoldDialogOpen} onOpenChange={setIsHoldDialogOpen}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Tahan Pesanan</DialogTitle>
            <DialogDescription>
              Keranjang disimpan sebagai pending order, stok direservasi, dan muncul di daftar
              Pesanan Tertunda untuk dilunasi nanti.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="hold-name">Nama pelanggan</Label>
              <Input id="hold-name" value={holdName} onChange={(e) => setHoldName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hold-phone">No. WhatsApp</Label>
              <Input id="hold-phone" inputMode="tel" value={holdPhone} onChange={(e) => setHoldPhone(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={holdDelivery === 'Ambil Sendiri' ? 'default' : 'secondary'} onClick={() => setHoldDelivery('Ambil Sendiri')}>Ambil Sendiri</Button>
              <Button type="button" variant={holdDelivery === 'Dikirim Toko' ? 'default' : 'secondary'} onClick={() => setHoldDelivery('Dikirim Toko')}>Dikirim Toko</Button>
            </div>
            <div className="space-y-1">
              <Label htmlFor="hold-expiry">Tenggat ambil (hari)</Label>
              <Input id="hold-expiry" type="number" min={1} max={30} value={holdExpiryDays} onChange={(e) => setHoldExpiryDays(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hold-notes">Catatan</Label>
              <Textarea id="hold-notes" value={holdNotes} onChange={(e) => setHoldNotes(e.target.value)} placeholder="mis. diambil besok sore" />
            </div>
            <p className="text-sm text-muted-foreground">Subtotal barang: Rp {subtotal.toLocaleString('id-ID')} (pajak/biaya layanan dihitung server; diskon/poin diterapkan saat pelunasan)</p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setIsHoldDialogOpen(false)}>Batal</Button>
            <Button disabled={isHolding} onClick={handleHoldOrder}>Tahan Pesanan</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!variantPickerProduct} onOpenChange={(open) => { if (!open) setVariantPickerProduct(null); }}>
        <DialogContent className="sm:max-w-[425px] max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-headline tracking-wider">Pilih Varian</DialogTitle>
            <DialogDescription>{variantPickerProduct?.name}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {(variantPickerProduct?.variants ?? []).map((variant) => {
              const available = variantPickerProduct ? cartStockLimit(variantPickerProduct, variant.id) : 0;
              const inCart = cart.find(item => cartLineKey(item.productId, item.variantId ?? null) === cartLineKey(variantPickerProduct!.id, variant.id))?.quantity ?? 0;
              const resolved = resolveUnitPrice({
                normalPrice: variant.price,
                wholesaleTiers: variant.wholesaleTiers,
                memberPrices: variant.memberPrices,
                quantity: Math.max(1, inCart + 1),
                memberTier: selectedCustomer?.memberTier ?? null,
              });
              return (
                <Button
                  key={variant.id}
                  variant="outline"
                  className="h-auto w-full justify-between py-3 text-left"
                  disabled={available === 0 || inCart >= available}
                  onClick={() => variantPickerProduct && addToCart(variantPickerProduct, variant)}
                >
                  <span>
                    <span className="block font-semibold">{variant.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {variant.sku || variant.barcode || ''} • stok tersedia {available}{inCart > 0 ? ` • di keranjang ${inCart}` : ''}
                    </span>
                    {(variant.wholesaleTiers?.length ?? 0) > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        Grosir {variant.wholesaleTiers!.map(t => `≥${t.minQty}: Rp ${t.price.toLocaleString('id-ID')}`).join(', ')}
                      </span>
                    )}
                  </span>
                  <span className="text-right">
                    <span className="block font-semibold">Rp {resolved.price.toLocaleString('id-ID')}</span>
                    {resolved.normalPrice > resolved.price && (
                      <span className="block text-xs text-muted-foreground line-through">Rp {resolved.normalPrice.toLocaleString('id-ID')}</span>
                    )}
                    {priceSourceLabel(resolved.source) && (
                      <Badge variant="secondary" className="mt-1">{priceSourceLabel(resolved.source)}</Badge>
                    )}
                  </span>
                </Button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={isScannerOpen} onOpenChange={setIsScannerOpen}>
        <DialogContent className="sm:max-w-[425px] md:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-headline tracking-wider">Scan Barcode</DialogTitle>
            <DialogDescription>
              Arahkan kamera ke barcode produk untuk menambahkannya ke keranjang.
            </DialogDescription>
          </DialogHeader>
          <BarcodeScanner onScan={handleBarcodeScanned} />
        </DialogContent>
      </Dialog>
      
      <AlertDialog open={isCheckoutConfirmationOpen} onOpenChange={setIsCheckoutConfirmationOpen}>
        <AlertDialogContent>
            <AlertDialogHeader>
                <AlertDialogTitle>Konfirmasi Transaksi</AlertDialogTitle>
                <AlertDialogDescription>
                    Anda akan menyelesaikan transaksi dengan total Rp {totalAmount.toLocaleString('id-ID')} menggunakan metode pembayaran {paymentMethod}.
                    {activePendingOrder && pendingPaidAmount > 0 && <> Sisa yang dibayar sekarang Rp {amountDueNow.toLocaleString('id-ID')}.</>}
                    {paymentMethod === 'Cash' && <> Uang diterima Rp {(Number(cashReceived.replace(/\D/g, '')) || 0).toLocaleString('id-ID')}, kembalian Rp {Math.max(0, (Number(cashReceived.replace(/\D/g, '')) || 0) - amountDueNow).toLocaleString('id-ID')}.</>}
                    <br/><br/>
                    Pastikan detail pesanan sudah benar. Lanjutkan?
                </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
                <AlertDialogCancel>Batal</AlertDialogCancel>
                <AlertDialogAction onClick={handleCheckout}>
                    Ya, Lanjutkan
                </AlertDialogAction>
            </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

       {noteProduct && (
            <NoteDialog
                open={!!noteProduct}
                onOpenChange={() => setNoteProduct(null)}
                note={noteProduct.notes || ''}
                onSave={(newNote) => handleNoteSave(cartLineKey(noteProduct.productId, noteProduct.variantId ?? null), newNote)}
            />
        )}
    </>
  );
}

    