

'use client';

import * as React from 'react';
import type { Store as StoreType, Product, ProductCategory, RedemptionOption, Customer, OrderPayload, CartItem, ProductInfo, PendingOrder } from '@/lib/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import Image from 'next/image';
import { Store, PackageX, MessageCircle, Sparkles, Send, Loader, Gift, ShoppingCart, PlusCircle, MinusCircle, XCircle, LogIn, UserCircle, LogOut, Crown, Coins, Receipt, Percent, HandCoins, MessageSquare, Car, Footprints, ShoppingBag, QrCode, Info, Search, History, LayoutGrid, Rows3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter, SheetTrigger, SheetClose } from '@/components/ui/sheet';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import ReactMarkdown from 'react-markdown';
import { CatalogAssistantInput, CatalogAssistantOutput } from '@/lib/types';
import { useParams } from 'next/navigation';
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel"
import Autoplay from "embla-carousel-autoplay"
import { cn } from '@/lib/utils';
import { CustomerAuthDialog } from '@/components/catalog/customer-auth-dialog';
import { useToast } from '@/hooks/use-toast';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { QrisPaymentCode } from '@/components/qris-payment-code';
import {
    cartLineKey,
    hasVariants,
    priceSourceLabel,
    productAvailableStock,
    productDisplayPrice,
    resolveUnitPrice,
    sellableUnit,
} from '@/lib/pricing';
import { Badge } from '@/components/ui/badge';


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

function ProductDetailDialog({ product, open, onOpenChange }: { product: Product | null, open: boolean, onOpenChange: (open: boolean) => void }) {
    if (!product) return null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <div className="relative w-full h-48 rounded-lg overflow-hidden mb-4">
                        <Image src={product.imageUrl} alt={product.name} layout="fill" objectFit="cover" unoptimized/>
                    </div>
                    <DialogTitle className="font-headline tracking-wider text-2xl">{product.name}</DialogTitle>
                    <DialogDescription className="text-primary font-bold text-lg">
                        {hasVariants(product) ? 'mulai ' : ''}Rp {productDisplayPrice(product).toLocaleString('id-ID')}
                    </DialogDescription>
                </DialogHeader>
                {product.description && (
                    <div className="py-4 text-sm text-muted-foreground">
                        {product.description}
                    </div>
                )}
                {hasVariants(product) && (
                    <div className="space-y-1 pb-4 text-sm">
                        {(product.variants ?? []).map((variant) => (
                            <p key={variant.id} className="flex justify-between gap-2">
                                <span>{variant.name} <span className="text-muted-foreground">(stok {variant.stock})</span></span>
                                <span className="font-semibold">Rp {variant.price.toLocaleString('id-ID')}</span>
                            </p>
                        ))}
                    </div>
                )}
                {!hasVariants(product) && (product.wholesaleTiers?.length ?? 0) > 0 && (
                    <p className="pb-4 text-sm text-muted-foreground">
                        Harga grosir: {product.wholesaleTiers!.map(t => `≥${t.minQty} Rp ${t.price.toLocaleString('id-ID')}`).join(', ')}
                    </p>
                )}
                <DialogFooter>
                    <Button onClick={() => onOpenChange(false)}>Tutup</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}


function groupProducts(products: Product[]): Record<string, Product[]> {
    return products.reduce((acc, product) => {
        const category = product.category || 'Lainnya';
        if (!acc[category]) {
            acc[category] = [];
        }
        acc[category].push(product);
        return acc;
    }, {} as Record<ProductCategory, Product[]>);
}


type ChatMessage = {
  sender: 'user' | 'ai';
  text: string;
};

function CatalogAIChat({ store, productContext, open, onOpenChange, initialQuestion }: { store: StoreType, productContext: ProductInfo, open: boolean, onOpenChange: (open: boolean) => void, initialQuestion: string | null }) {
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [input, setInput] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(false);
  const scrollAreaRef = React.useRef<HTMLDivElement>(null);

  const sendMessage = React.useCallback(async (question: string) => {
    setIsLoading(true);
    setInput('');

    // Add user message immediately if it's not the initial, automated question
    if (question !== initialQuestion) {
       setMessages(prev => [...prev, { sender: 'user', text: question }]);
    }

    try {
        const payload: CatalogAssistantInput = {
            userQuestion: question,
            productContext: productContext,
            storeName: store.name,
        };

        const response = await fetch('/api/catalog-assistant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || 'Gagal mendapatkan jawaban dari AI.');
        }

        const result: CatalogAssistantOutput = await response.json();
        setMessages(prev => [...prev, { sender: 'ai', text: result.answer }]);

    } catch (error) {
        setMessages(prev => [...prev, { sender: 'ai', text: `Maaf, terjadi kesalahan: ${(error as Error).message}` }]);
    } finally {
        setIsLoading(false);
    }
  }, [initialQuestion, productContext, store.name]);

  React.useEffect(() => {
    if (open) {
      const introMessage = { sender: 'ai' as const, text: `Halo! Saya asisten AI dari ${store.name}. Ada yang bisa saya bantu terkait produk ${productContext.name}?` };
      setMessages([introMessage]);
      if (initialQuestion) {
        sendMessage(initialQuestion);
      }
    }
  }, [open, initialQuestion, store.name, productContext.name, sendMessage]);

  React.useEffect(() => {
    if (scrollAreaRef.current) {
        setTimeout(() => {
            const viewport = scrollAreaRef.current?.querySelector('div[data-radix-scroll-area-viewport]');
            if (viewport) viewport.scrollTop = viewport.scrollHeight;
        }, 100);
    }
}, [messages]);

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;
    sendMessage(input);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md flex flex-col h-screen sm:h-[80vh]">
        <DialogHeader>
          <DialogTitle className="font-headline tracking-wider flex items-center gap-2">
            <Sparkles className="text-primary"/> Asisten AI - {store.name}
          </DialogTitle>
        </DialogHeader>
        <ScrollArea className="flex-grow pr-4 -mr-4" ref={scrollAreaRef}>
            <div className="space-y-4">
                {messages.map((message, index) => (
                    <div key={index} className={`flex items-start gap-2 ${message.sender === 'user' ? 'justify-end' : ''}`}>
                         {message.sender === 'ai' && (
                            <Avatar className='h-8 w-8'>
                                <AvatarFallback className='bg-primary text-primary-foreground'><Sparkles className='h-5 w-5'/></AvatarFallback>
                            </Avatar>
                        )}
                        <div className={`rounded-lg p-3 max-w-[80%] ${message.sender === 'ai' ? 'bg-secondary' : 'bg-primary text-primary-foreground'}`}>
                             <ReactMarkdown className="prose prose-sm dark:prose-invert max-w-none">{message.text}</ReactMarkdown>
                        </div>
                    </div>
                ))}
                {isLoading && (
                    <div className="flex items-start gap-2">
                        <Avatar className='h-8 w-8'>
                            <AvatarFallback className='bg-primary text-primary-foreground'><Sparkles className='h-5 w-5'/></AvatarFallback>
                        </Avatar>
                         <div className="rounded-lg p-3 bg-secondary">
                            <Loader className="h-5 w-5 animate-spin" />
                        </div>
                    </div>
                )}
            </div>
        </ScrollArea>
        <DialogFooter>
            <form onSubmit={handleFormSubmit} className="flex w-full items-center space-x-2">
                <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Tanya tentang produk ini..." disabled={isLoading} />
                <Button type="submit" size="icon" disabled={isLoading || !input.trim()}>
                    <Send className="h-4 w-4" />
                </Button>
            </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PromotionSection({ promotions }: { promotions: RedemptionOption[] }) {
    if (promotions.length === 0) return null;

    if (promotions.length === 1) {
        const promo = promotions[0];
        return (
            <section className="mb-8">
                 <Card className="bg-primary/10 border-primary/30">
                    <CardHeader>
                        <CardTitle className="flex items-center gap-2 text-primary"><Gift /> Promo Spesial!</CardTitle>
                    </CardHeader>
                    <CardContent>
                        <p className="text-lg font-semibold">{promo.description}</p>
                        <p className="text-muted-foreground">Tukarkan dengan {promo.pointsRequired.toLocaleString('id-ID')} Poin</p>
                    </CardContent>
                </Card>
            </section>
        )
    }

    return (
        <section className="mb-8">
            <Carousel
                plugins={[
                    Autoplay({
                        delay: 5000,
                    }),
                ]}
                className="w-full"
            >
                <CarouselContent>
                    {promotions.map((promo) => (
                        <CarouselItem key={promo.id}>
                            <Card className="bg-primary/10 border-primary/30">
                                <CardHeader>
                                    <CardTitle className="flex items-center gap-2 text-primary"><Gift /> Promo Spesial!</CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <p className="text-lg font-semibold">{promo.description}</p>
                                    <p className="text-muted-foreground">Tukarkan dengan {promo.pointsRequired.toLocaleString('id-ID')} Poin</p>
                                </CardContent>
                            </Card>
                        </CarouselItem>
                    ))}
                </CarouselContent>
                <CarouselPrevious className="left-2" />
                <CarouselNext className="right-2" />
            </Carousel>
        </section>
    );
}

function OrderStatusCard({ order, onComplete }: { order: PendingOrder, onComplete: () => void }) {
    const statusText: Record<string, string> = {
        'Baru': 'Pesanan diterima, menunggu diproses toko.',
        'Disiapkan': 'Pesanan Anda sedang disiapkan.',
        'Siap Diambil': 'Pesanan siap diambil di toko.',
        'Siap Dikirim': 'Pesanan siap dikirim oleh toko.',
        'Selesai': 'Pesanan selesai. Terima kasih!',
        'Batal': 'Pesanan dibatalkan oleh toko.',
        'Kedaluwarsa': 'Pesanan melewati tenggat ambil dan dibatalkan otomatis.',
    };
    const paid = order.paidAmount ?? 0;
    const remaining = Math.max(0, order.totalAmount - paid);
    const isFinal = order.status === 'Selesai' || order.status === 'Batal' || order.status === 'Kedaluwarsa';
    return (
        <Card className="mb-8 bg-amber-500/10 border-amber-500/30">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-amber-700">
                    {!isFinal && <Loader className="animate-spin"/>}
                    {order.orderCode ? `Pesanan ${order.orderCode}: ` : 'Pesanan Anda: '}{order.status}
                </CardTitle>
                <CardDescription>{statusText[order.status] ?? 'Status pesanan Anda.'}</CardDescription>
            </CardHeader>
            <CardContent>
                <div className="space-y-2">
                    <h4 className="font-semibold">Rincian Pesanan:</h4>
                     {order.items.map(item => (
                        <div key={cartLineKey(item.productId, item.variantId ?? null)} className="flex justify-between items-start text-sm">
                            <div>
                                <p>{item.quantity}x {item.productName}{priceSourceLabel(item.priceSource) ? ` (${priceSourceLabel(item.priceSource)})` : ''}</p>
                                {item.notes && <p className="text-xs italic text-gray-600 pl-2"> &#x21B3; {item.notes}</p>}
                            </div>
                            <p className="font-mono">Rp {(item.quantity * item.price).toLocaleString('id-ID')}</p>
                        </div>
                    ))}
                    <Separator className="my-2"/>
                    <div className="flex justify-between font-bold">
                        <span>Total</span>
                        <span>Rp {order.totalAmount.toLocaleString('id-ID')}</span>
                    </div>
                    {paid > 0 && (
                        <>
                            <div className="flex justify-between text-sm text-emerald-700">
                                <span>Sudah dibayar (DP)</span>
                                <span>Rp {paid.toLocaleString('id-ID')}</span>
                            </div>
                            <div className="flex justify-between text-sm font-semibold">
                                <span>Sisa bayar</span>
                                <span>Rp {remaining.toLocaleString('id-ID')}</span>
                            </div>
                        </>
                    )}
                    {order.expiresAt && !isFinal && (
                        <p className="text-xs text-muted-foreground">
                            Tenggat ambil: {new Date(order.expiresAt).toLocaleString('id-ID')}
                        </p>
                    )}
                    {order.status === 'Batal' && order.cancelReason && (
                        <p className="text-sm text-destructive">Alasan: {order.cancelReason}</p>
                    )}
                </div>
            </CardContent>
            <CardFooter>
                <Button variant="ghost" className="text-muted-foreground" onClick={onComplete}>
                    Pesanan Sudah Diterima? Hapus Status
                </Button>
            </CardFooter>
        </Card>
    )
}

function AddressDialog({ open, onOpenChange, onSave, currentAddress, currentLat, currentLng }: { open: boolean; onOpenChange: (open: boolean) => void; onSave: (address: string, lat?: number, lng?: number) => void; currentAddress: string, currentLat?: number, currentLng?: number }) {
    const [address, setAddress] = React.useState(currentAddress);
    const [latitude, setLatitude] = React.useState(currentLat);
    const [longitude, setLongitude] = React.useState(currentLng);
    const { toast } = useToast();

    const handleSave = () => {
        if (!address.trim()) {
            toast({ variant: 'destructive', title: 'Alamat tidak boleh kosong.' });
            return;
        }
        onSave(address, latitude, longitude);
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Lengkapi Alamat Pengiriman</DialogTitle>
                </DialogHeader>
                <div className="py-4 space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="address-input">Alamat Lengkap</Label>
                        <Textarea id="address-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Masukkan alamat lengkap Anda..." rows={4} />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                       <div className="space-y-2">
                         <Label htmlFor="lat-input">Latitude (Opsional)</Label>
                         <Input id="lat-input" type="number" step="any" value={latitude ?? ''} onChange={(e) => setLatitude(parseFloat(e.target.value))} placeholder="-6.2088" />
                       </div>
                       <div className="space-y-2">
                         <Label htmlFor="lng-input">Longitude (Opsional)</Label>
                         <Input id="lng-input" type="number" step="any" value={longitude ?? ''} onChange={(e) => setLongitude(parseFloat(e.target.value))} placeholder="106.8456" />
                       </div>
                    </div>
                </div>
                <DialogFooter>
                    <Button onClick={handleSave}>Simpan Alamat</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function QrisPaymentDialog({ open, onOpenChange, store, amount, reference }: { open: boolean; onOpenChange: (open: boolean) => void; store: StoreType; amount: number; reference?: string; }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="text-center font-headline tracking-wider">Pembayaran QRIS</DialogTitle>
                    <DialogDescription className="text-center">Silakan scan QR Code di bawah ini untuk membayar.</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col items-center justify-center py-4 gap-4">
                    <QrisPaymentCode
                        qrisPayload={store.qrisPayload}
                        qrisImageUrl={store.qrisImageUrl}
                        amount={amount}
                        storeName={store.name}
                        reference={reference}
                        size={250}
                    />
                    <Alert>
                        <QrCode className="h-4 w-4" />
                        <AlertTitle>Penting!</AlertTitle>
                        <AlertDescription>
                            Setelah membayar, pesanan Anda akan segera diproses oleh kasir.
                        </AlertDescription>
                    </Alert>
                </div>
                <DialogFooter>
                     <Button onClick={() => onOpenChange(false)} className="w-full">Tutup</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

export default function CatalogPage() {
    const params = useParams();
    const slug = params?.slug as string;
    const { toast } = useToast();
    const [store, setStore] = React.useState<StoreType | null>(null);
    const [products, setProducts] = React.useState<Product[]>([]);
    const [promotions, setPromotions] = React.useState<RedemptionOption[]>([]);
    const [error, setError] = React.useState<string | undefined>(undefined);
    const [isLoading, setIsLoading] = React.useState(true);

    // --- Product Detail Dialog State ---
    const [selectedProductDetail, setSelectedProductDetail] = React.useState<Product | null>(null);

    // --- AI Chat State ---
    const [isChatOpen, setIsChatOpen] = React.useState(false);
    const [initialChatQuestion, setInitialChatQuestion] = React.useState<string | null>(null);
    const [currentProductContext, setCurrentProductContext] = React.useState<ProductInfo | null>(null);

    const [selectedCategory, setSelectedCategory] = React.useState<string | null>(null);
    const [searchQuery, setSearchQuery] = React.useState('');
    const [gridCols, setGridCols] = React.useState<'1' | '2'>('2');
    const changeGridCols = (cols: '1' | '2') => { setGridCols(cols); try { localStorage.setItem('paguyuban-katalog-grid', cols); } catch { /* abaikan */ } };
    const [cart, setCart] = React.useState<CartItem[]>([]);
    const [selectedVariantByProduct, setSelectedVariantByProduct] = React.useState<Record<string, string>>({});
    const [isSubmittingOrder, setIsSubmittingOrder] = React.useState(false);

    // --- Note Dialog State ---
    const [noteProduct, setNoteProduct] = React.useState<CartItem | null>(null);

    // --- Customer Auth State ---
    const [isAuthDialogOpen, setIsAuthDialogOpen] = React.useState(false);
    const [loggedInCustomer, setLoggedInCustomer] = React.useState<Customer | null>(null);
    const sessionKey = `chika-customer-session-${slug}`;

    // --- Order Status State ---
    const [activeOrder, setActiveOrder] = React.useState<(PendingOrder & { statusToken?: string }) | null>(null);
    const activeOrderKey = `chika-active-order-${slug}`;

    // --- Delivery Method & Address ---
    const [deliveryMethod, setDeliveryMethod] = React.useState<'Ambil Sendiri' | 'Dikirim Toko'>('Ambil Sendiri');
    const [paymentMethod, setPaymentMethod] = React.useState<'Bayar di Kasir' | 'QRIS'>('Bayar di Kasir');
    const [orderNotes, setOrderNotes] = React.useState('');
    const [isAddressDialogOpen, setIsAddressDialogOpen] = React.useState(false);
    const [isQrisDialogOpen, setIsQrisDialogOpen] = React.useState(false);


    React.useEffect(() => {
        // This effect runs only on the client
        try { const savedGrid = localStorage.getItem('paguyuban-katalog-grid'); if (savedGrid === '1' || savedGrid === '2') setGridCols(savedGrid); } catch { /* abaikan */ }
        const savedSession = localStorage.getItem(sessionKey);
        if (savedSession) {
            try {
                setLoggedInCustomer(JSON.parse(savedSession));
            } catch {
                localStorage.removeItem(sessionKey);
            }
        }
        const savedOrder = localStorage.getItem(activeOrderKey);
        if (savedOrder) {
            try {
                setActiveOrder(JSON.parse(savedOrder));
            } catch {
                localStorage.removeItem(activeOrderKey);
            }
        }
    }, [sessionKey, activeOrderKey]);

    // Status pesanan terkini dari server (token acak milik pelanggan),
    // menggantikan status statis localStorage. Polling 15 detik.
    React.useEffect(() => {
        if (!activeOrder?.id || !activeOrder?.statusToken) return;
        let cancelled = false;
        const fetchStatus = async () => {
            try {
                const response = await fetch('/api/catalog/order-status', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ orderId: activeOrder.id, token: activeOrder.statusToken }),
                });
                if (!response.ok || cancelled) return;
                const data = await response.json();
                setActiveOrder(prev => {
                    if (!prev || prev.id !== data.orderId) return prev;
                    const next = {
                        ...prev,
                        status: data.status,
                        orderCode: data.orderCode ?? prev.orderCode,
                        items: data.items ?? prev.items,
                        totalAmount: data.totalAmount ?? prev.totalAmount,
                        paidAmount: data.paidAmount ?? 0,
                        expiresAt: data.expiresAt ?? prev.expiresAt,
                        cancelReason: data.cancelReason ?? prev.cancelReason,
                    };
                    localStorage.setItem(activeOrderKey, JSON.stringify(next));
                    return next;
                });
            } catch {
                // Jaringan gagal: pertahankan status terakhir.
            }
        };
        fetchStatus();
        const interval = setInterval(fetchStatus, 15000);
        return () => { cancelled = true; clearInterval(interval); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeOrder?.id, activeOrder?.statusToken, activeOrderKey]);

    React.useEffect(() => {
        if (!slug) return;
        async function fetchData() {
            setIsLoading(true);
            setError(undefined);
            try {
                const response = await fetch(`/api/catalog-data?slug=${slug}`);
                if (!response.ok) {
                    const errorData = await response.json();
                    throw new Error(errorData.error || 'Gagal memuat data katalog.');
                }
                const data = await response.json();
                if (data.error) {
                    throw new Error(data.error);
                }

                setStore(data.store);
                setProducts(data.products);
                setPromotions(data.promotions);

            } catch (e) {
                setError((e as Error).message);
                setStore(null);
                setProducts([]);
                setPromotions([]);
            } finally {
                setIsLoading(false);
            }
        }
        fetchData();

    }, [slug]);

    // Harga tampil: grosir/member termurah menurut qty + tier
    // pelanggan login; server menghitung ulang saat pesanan dibuat
    // (tier diverifikasi dari dokumen pelanggan, bukan klaim klien).
    const pricedCart = React.useMemo(() => cart.map((item) => {
        const product = products.find(p => p.id === item.productId);
        const unit = product ? sellableUnit(product, item.variantId ?? null) : null;
        if (!unit) return item;
        const resolved = resolveUnitPrice({
            normalPrice: unit.price,
            wholesaleTiers: unit.wholesaleTiers,
            memberPrices: unit.memberPrices,
            quantity: item.quantity,
            memberTier: loggedInCustomer?.memberTier ?? null,
        });
        return { ...item, price: resolved.price, normalPrice: resolved.normalPrice, priceSource: resolved.source };
    }), [cart, products, loggedInCustomer]);

    const {
        cartSubtotal,
        taxAmount,
        serviceFeeAmount,
        totalAmount
    } = React.useMemo(() => {
        const subtotal = pricedCart.reduce((total, item) => total + item.price * item.quantity, 0);
        const taxRate = store?.financialSettings?.taxPercentage ?? 0;
        const serviceRate = store?.financialSettings?.serviceFeePercentage ?? 0;

        const tax = subtotal * (taxRate / 100);
        const service = subtotal * (serviceRate / 100);
        const total = subtotal + tax + service;

        return {
            cartSubtotal: subtotal,
            taxAmount: tax,
            serviceFeeAmount: service,
            totalAmount: total
        };
    }, [pricedCart, store]);

    const cartItemCount = cart.reduce((total, item) => total + item.quantity, 0);

    const handleLoginSuccess = (customer: Customer) => {
        setLoggedInCustomer(customer);
        localStorage.setItem(sessionKey, JSON.stringify(customer));
        setIsAuthDialogOpen(false);
        toast({
            title: `Selamat Datang, ${customer.name}!`,
            description: "Anda berhasil masuk. Sekarang Anda bisa memesan langsung.",
        });
    };

    const handleLogout = () => {
        setLoggedInCustomer(null);
        localStorage.removeItem(sessionKey);
        toast({
            title: "Anda telah keluar.",
        });
    };


    const selectedVariant = (product: Product) => {
        if (!hasVariants(product)) return undefined;
        const chosenId = selectedVariantByProduct[product.id];
        return (
            (product.variants ?? []).find(v => v.id === chosenId) ??
            (product.variants ?? []).find(v => v.stock > 0) ??
            (product.variants ?? [])[0]
        );
    };

    const addToCart = (product: Product) => {
        // Batas stok di sisi tampilan; server tetap memvalidasi ulang
        // harga dan stok per varian saat pesanan dibuat.
        const variant = selectedVariant(product);
        const unit = sellableUnit(product, variant?.id ?? null);
        if (!unit) return;
        const key = cartLineKey(product.id, variant?.id ?? null);
        const inCart = cart.find(item => cartLineKey(item.productId, item.variantId ?? null) === key)?.quantity ?? 0;
        if (inCart >= unit.stock) {
            toast({
                variant: 'destructive',
                title: 'Stok tidak mencukupi',
                description: `Stok ${unit.displayName} tersisa ${Math.max(0, unit.stock)}.`,
            });
            return;
        }
        setCart(currentCart => {
            const existingItem = currentCart.find(item => cartLineKey(item.productId, item.variantId ?? null) === key);
            if (existingItem) {
                return currentCart.map(item =>
                    cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, quantity: item.quantity + 1 } : item
                );
            }
            return [...currentCart, {
                productId: product.id,
                productName: unit.displayName,
                ...(unit.variantId ? { variantId: unit.variantId, variantName: unit.variantName ?? '' } : {}),
                ...(unit.sku ? { sku: unit.sku } : {}),
                price: unit.price,
                normalPrice: unit.price,
                quantity: 1,
                notes: '',
            }];
        });
    };

    const updateQuantity = (key: string, newQuantity: number) => {
        const line = cart.find(item => cartLineKey(item.productId, item.variantId ?? null) === key);
        const product = line ? products.find(p => p.id === line.productId) : undefined;
        const unit = product && line ? sellableUnit(product, line.variantId ?? null) : null;
        if (unit && line && newQuantity > unit.stock) {
            toast({
                variant: 'destructive',
                title: 'Stok tidak mencukupi',
                description: `Stok ${unit.displayName} tersisa ${Math.max(0, unit.stock)}.`,
            });
            newQuantity = Math.max(0, unit.stock);
        }
        if (newQuantity <= 0) {
            setCart(currentCart => currentCart.filter(item => cartLineKey(item.productId, item.variantId ?? null) !== key));
        } else {
            setCart(currentCart =>
                currentCart.map(item =>
                    cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, quantity: newQuantity } : item
                )
            );
        }
    };

     const handleNoteSave = (key: string, newNote: string) => {
        setCart(currentCart =>
            currentCart.map(item =>
                cartLineKey(item.productId, item.variantId ?? null) === key ? { ...item, notes: newNote } : item
            )
        );
    };

    const handleAskAI = (product: Product) => {
        setCurrentProductContext({
            name: product.name,
            description: product.description,
            price: product.price,
        });
        setInitialChatQuestion(`Jelaskan tentang ${product.name}`);
        setIsChatOpen(true);
    };

    const handleCreateOrder = async () => {
        if (!loggedInCustomer || !store || cart.length === 0) return;

        if (deliveryMethod === 'Dikirim Toko' && !loggedInCustomer.address) {
            toast({
                variant: 'destructive',
                title: 'Alamat Pengiriman Diperlukan',
                description: 'Mohon lengkapi alamat Anda terlebih dahulu.',
            });
            setIsAddressDialogOpen(true);
            return;
        }

        setIsSubmittingOrder(true);
        try {
            const payload: OrderPayload = {
                storeId: store.id,
                customer: loggedInCustomer,
                cart: cart.map(item => ({
                    productId: item.productId,
                    productName: item.productName,
                    variantId: item.variantId,
                    price: item.price,
                    quantity: item.quantity,
                    notes: item.notes,
                })),
                subtotal: cartSubtotal,
                taxAmount: taxAmount,
                serviceFeeAmount: serviceFeeAmount,
                totalAmount: totalAmount,
                deliveryMethod: deliveryMethod,
                paymentMethod: paymentMethod,
                notes: orderNotes,
            };
            const response = await fetch('/api/catalog/order', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Gagal membuat pesanan.');
            }
            const result = await response.json();

            if (result.success) {
                const newOrder: PendingOrder & { statusToken?: string } = {
                    id: result.orderId,
                    orderCode: result.orderCode,
                    statusToken: result.statusToken,
                    expiresAt: result.expiresAt,
                    paidAmount: 0,
                    storeId: store.id,
                    customer: loggedInCustomer,
                    items: result.items ?? cart,
                    subtotal: result.subtotal ?? cartSubtotal,
                    taxAmount: result.taxAmount ?? taxAmount,
                    serviceFeeAmount: result.serviceFeeAmount ?? serviceFeeAmount,
                    totalAmount: result.totalAmount ?? totalAmount,
                    deliveryMethod: deliveryMethod,
                    paymentMethod: paymentMethod,
                    notes: orderNotes,
                    status: 'Baru',
                    createdAt: new Date().toISOString(),
                };
                setActiveOrder(newOrder);
                localStorage.setItem(activeOrderKey, JSON.stringify(newOrder));
            }

            if (paymentMethod === 'QRIS' && (store.qrisPayload || store.qrisImageUrl)) {
                setIsQrisDialogOpen(true);
            } else {
                 toast({
                    title: 'Pesanan Berhasil Dibuat!',
                    description: 'Pesanan Anda sedang diproses oleh kasir. Mohon tunggu notifikasi selanjutnya.',
                });
            }
            setCart([]);
            setOrderNotes('');

        } catch (error) {
            toast({
                variant: 'destructive',
                title: 'Gagal Membuat Pesanan',
                description: (error as Error).message,
            });
        } finally {
            setIsSubmittingOrder(false);
        }
    };

    const handleSaveAddress = async (address: string, lat?: number, lng?: number) => {
        if (!loggedInCustomer || !store) return;

        try {
            const response = await fetch('/api/customer-auth', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    storeId: store.id,
                    customerId: loggedInCustomer.id,
                    address,
                    latitude: lat,
                    longitude: lng,
                })
            });

            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Gagal menyimpan alamat.');

            handleLoginSuccess(data.customer); // Update local state with new customer data
            toast({ title: 'Alamat berhasil diperbarui!' });

        } catch (error) {
            toast({ variant: 'destructive', title: 'Error', description: (error as Error).message });
        }
    };

    const handleCompleteOrder = () => {
        setActiveOrder(null);
        localStorage.removeItem(activeOrderKey);
        toast({
            title: "Status Dihapus",
            description: "Terima kasih atas kunjungan Anda!",
        });
    }

    const categories = React.useMemo(() => {
        const uniqueCategories = new Set(products.map(p => p.category));
        return ['Semua', ...Array.from(uniqueCategories)];
    }, [products]);

    const filteredProducts = React.useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const searched = q
            ? products.filter(p =>
                p.name.toLowerCase().includes(q) ||
                (p.category || '').toLowerCase().includes(q) ||
                (p.description || '').toLowerCase().includes(q))
            : products;
        if (!selectedCategory || selectedCategory === 'Semua') {
            return groupProducts(searched);
        }
        const inCategory = searched.filter(p => p.category === selectedCategory);
        return inCategory.length > 0 ? { [selectedCategory]: inCategory } : {};
    }, [products, selectedCategory, searchQuery]);

    const visibleProductCount = React.useMemo(
        () => Object.values(filteredProducts).reduce((total, list) => total + list.length, 0),
        [filteredProducts],
    );

    if (isLoading) {
        return (
             <div className="flex min-h-screen items-center justify-center bg-secondary">
                 <Loader className="h-8 w-8 animate-spin text-primary"/>
            </div>
        )
    }

    if (error || !store) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-secondary p-4">
                <Alert variant="destructive" className="w-auto max-w-md">
                    <Store className="h-4 w-4" />
                    <AlertTitle>Katalog Tidak Tersedia</AlertTitle>
                    <AlertDescription>{error || "Katalog yang Anda cari tidak dapat ditemukan."}</AlertDescription>
                </Alert>
            </div>
        );
    }

    return (
        <>
        <Sheet>
        <div className="min-h-screen bg-background">
            <header className="border-b px-4 py-4">
                <div className="container mx-auto w-full min-w-0 max-w-4xl">
                    <h1 className="break-words text-center text-2xl font-headline font-bold tracking-wider sm:text-3xl">{store.name}</h1>
                    {store.location && <p className="mt-1 text-center text-sm text-muted-foreground">{store.location}</p>}
                    {(store.description || store.businessDescription) && (
                        <p className="mt-1 line-clamp-2 text-center text-xs text-muted-foreground sm:text-sm">{store.description || store.businessDescription}</p>
                    )}
                    <div className="mt-3 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                            {activeOrder && (
                                <Button variant="ghost" size="sm" className="px-2" onClick={() => document.getElementById('pesanan-saya')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                                    <History className="mr-1.5 h-4 w-4 shrink-0" /> Pesanan Saya
                                </Button>
                            )}
                        </div>
                        <div className="min-w-0 shrink-0">
                            {loggedInCustomer ? (
                                <Popover>
                                    <PopoverTrigger asChild>
                                        <div className='flex cursor-pointer items-center justify-end gap-1.5 text-sm font-semibold' role="button">
                                            <UserCircle className="h-5 w-5 shrink-0" />
                                            <span className='max-w-24 truncate'>{loggedInCustomer.name.split(' ')[0]}</span>
                                        </div>
                                    </PopoverTrigger>
                                    <PopoverContent className="mr-4 w-auto space-y-2 p-4">
                                        <h4 className="font-medium leading-none">{loggedInCustomer.name}</h4>
                                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                            <Coins className="h-4 w-4 text-primary" /> Poin Anda: <span className="font-bold text-primary">{loggedInCustomer.loyaltyPoints}</span>
                                        </div>
                                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                            <Crown className="h-4 w-4 text-amber-500" /> Tier: <span className="font-bold text-foreground">{loggedInCustomer.memberTier}</span>
                                        </div>
                                        <Separator/>
                                        <Button variant="ghost" size="sm" onClick={handleLogout} className="h-auto w-full justify-start p-0 text-destructive">
                                            <LogOut className="mr-2 h-4 w-4" /> Keluar
                                        </Button>
                                    </PopoverContent>
                                </Popover>
                            ) : (
                                <Button variant="outline" size="sm" onClick={() => setIsAuthDialogOpen(true)}>
                                    <LogIn className="mr-2 h-4 w-4" /> Login
                                </Button>
                            )}
                        </div>
                    </div>
                </div>
            </header>

            <main className="container mx-auto w-full min-w-0 max-w-4xl overflow-x-clip p-4 pb-28 md:p-8 md:pb-28">
                 {activeOrder ? (
                    <div id="pesanan-saya" className="scroll-mt-4">
                        <OrderStatusCard order={activeOrder} onComplete={handleCompleteOrder} />
                    </div>
                 ) : (
                    <PromotionSection promotions={promotions} />
                 )}

                {products.length > 0 && (
                    <>
                    <div className="sticky top-0 z-10 -mx-4 space-y-3 bg-background/95 px-4 py-3 backdrop-blur-sm md:-mx-8 md:px-8">
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Cari produk… mis. sepatu, baju, tas"
                                className="w-full pl-9"
                                aria-label="Cari produk"
                            />
                        </div>
                        <div className="flex max-w-full gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Filter kategori">
                            {categories.map(category => (
                                <Button
                                    key={category}
                                    size="sm"
                                    variant={(selectedCategory === category || (selectedCategory === null && category === 'Semua')) ? 'default' : 'outline'}
                                    onClick={() => setSelectedCategory(category === 'Semua' ? null : category)}
                                    className="shrink-0 rounded-full"
                                >
                                    {category}
                                </Button>
                            ))}
                        </div>
                    </div>
                    <div className="mb-6 mt-3 flex items-center justify-between gap-2">
                        <p className="min-w-0 text-sm text-muted-foreground">
                            Menampilkan {visibleProductCount} produk
                            {selectedCategory && selectedCategory !== 'Semua' ? ` — ${selectedCategory}` : ''}.
                        </p>
                        <div className="flex shrink-0 items-center gap-0.5 rounded-full border p-0.5" role="group" aria-label="Pilihan tampilan grid">
                            <Button type="button" size="sm" variant={gridCols === '1' ? 'default' : 'ghost'} className="h-8 rounded-full px-2.5" aria-pressed={gridCols === '1'} title="Tampilan 1 kolom" onClick={() => changeGridCols('1')}>
                                <Rows3 className="h-4 w-4" /><span className="sr-only">1 kolom</span>
                            </Button>
                            <Button type="button" size="sm" variant={gridCols === '2' ? 'default' : 'ghost'} className="h-8 rounded-full px-2.5" aria-pressed={gridCols === '2'} title="Tampilan 2 kolom" onClick={() => changeGridCols('2')}>
                                <LayoutGrid className="h-4 w-4" /><span className="sr-only">2 kolom</span>
                            </Button>
                        </div>
                    </div>
                    </>
                )}

                 {visibleProductCount > 0 ? (
                    <div className="space-y-12">
                        {Object.entries(filteredProducts).map(([category, productsInCategory]) => (
                            <section key={category} id={category.replace(/\s+/g, '-')}>
                                <h2 className="mb-6 break-words border-b-2 border-primary pb-2 font-headline text-2xl font-bold">{category}</h2>
                                <div className={gridCols === '2' ? 'grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3' : 'mx-auto grid w-full max-w-xl grid-cols-1 gap-4'}>
                                    {productsInCategory.map(product => {
                                        const variant = selectedVariant(product);
                                        const unit = sellableUnit(product, variant?.id ?? null);
                                        const lineKey = cartLineKey(product.id, variant?.id ?? null);
                                        const itemInCart = cart.find(item => cartLineKey(item.productId, item.variantId ?? null) === lineKey);
                                        const resolved = unit ? resolveUnitPrice({
                                            normalPrice: unit.price,
                                            wholesaleTiers: unit.wholesaleTiers,
                                            memberPrices: unit.memberPrices,
                                            quantity: Math.max(1, itemInCart?.quantity ?? 1),
                                            memberTier: loggedInCustomer?.memberTier ?? null,
                                        }) : null;
                                        const totalAvailable = hasVariants(product) ? productAvailableStock(product) : product.stock;
                                        return (
                                        <Card key={product.id} className="group flex min-w-0 flex-col overflow-hidden">
                                            <div className={gridCols === '2' ? 'relative aspect-[4/3] cursor-pointer' : 'relative aspect-[16/10] cursor-pointer'} onClick={() => setSelectedProductDetail(product)}>
                                                <Image src={product.imageUrl} alt={product.name} fill className="object-cover transition-transform group-hover:scale-105" unoptimized/>
                                                {totalAvailable === 0 && (
                                                    <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                                                      <div className="text-center text-white">
                                                        <PackageX className="mx-auto h-8 w-8" />
                                                        <p className="font-bold">Stok Habis</p>
                                                      </div>
                                                    </div>
                                                )}
                                                <div className="absolute top-2 right-2 bg-background/80 rounded-full p-1">
                                                    <Info className="h-5 w-5 text-muted-foreground"/>
                                                </div>
                                            </div>
                                            <CardHeader className="flex-grow space-y-1 p-3 pb-0 sm:p-6 sm:pb-0">
                                                {product.category && (
                                                    <p className="mb-1 inline-flex max-w-full truncate rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold text-secondary-foreground sm:text-xs">{product.category}</p>
                                                )}
                                                <CardTitle className="line-clamp-2 text-sm leading-snug sm:text-lg">{product.name}</CardTitle>
                                                <CardDescription className="text-sm font-bold text-primary sm:text-base">
                                                    Rp {(resolved?.price ?? productDisplayPrice(product)).toLocaleString('id-ID')}
                                                    {resolved && resolved.normalPrice > resolved.price && (
                                                        <span className="ml-1 text-xs font-normal text-muted-foreground line-through sm:ml-2 sm:text-sm">Rp {resolved.normalPrice.toLocaleString('id-ID')}</span>
                                                    )}
                                                </CardDescription>
                                                {resolved && priceSourceLabel(resolved.source) && (
                                                    <Badge variant="secondary" className="mt-1 w-fit max-w-full truncate text-[10px] sm:text-xs">{priceSourceLabel(resolved.source)}</Badge>
                                                )}
                                                {unit && unit.wholesaleTiers.length > 0 && (
                                                    <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                                                        Grosir {unit.wholesaleTiers.map(t => `≥${t.minQty}: Rp ${t.price.toLocaleString('id-ID')}`).join(', ')}
                                                    </p>
                                                )}
                                                {hasVariants(product) && (
                                                    <div className="mt-2 flex flex-wrap gap-1">
                                                        {(product.variants ?? []).map(v => (
                                                            <Button
                                                                key={v.id}
                                                                type="button"
                                                                size="sm"
                                                                variant={variant?.id === v.id ? 'default' : 'outline'}
                                                                className="h-7 max-w-full px-2 text-xs"
                                                                disabled={v.stock === 0}
                                                                onClick={() => setSelectedVariantByProduct(prev => ({ ...prev, [product.id]: v.id }))}
                                                            >
                                                                <span className="truncate">{v.name}{v.stock === 0 ? ' (habis)' : ''}</span>
                                                            </Button>
                                                        ))}
                                                    </div>
                                                )}
                                            </CardHeader>
                                            {product.description && (
                                                <CardContent className="flex-grow p-3 pb-0 sm:p-6 sm:pb-0">
                                                    <p className="line-clamp-2 text-xs text-muted-foreground sm:text-sm">{product.description}</p>
                                                </CardContent>
                                            )}
                                             <CardFooter className="mt-auto flex-col items-stretch gap-2 p-3 pt-3 sm:p-6 sm:pt-4">
                                                {itemInCart?.notes && (
                                                    <Button variant="outline" size="sm" className="w-full text-xs text-muted-foreground truncate" onClick={() => setNoteProduct(itemInCart)}>
                                                        Catatan: {itemInCart.notes}
                                                    </Button>
                                                )}
                                                <div className={gridCols === '2' ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'grid grid-cols-2 gap-2'}>
                                                    <Button variant="secondary" size="sm" className="h-8 w-full px-2 text-xs col-span-2" onClick={() => handleAskAI(product)}>
                                                        <Sparkles className="mr-1 h-3.5 w-3.5 shrink-0" /> Tanya Chika AI
                                                    </Button>
                                                </div>
                                                {(unit?.stock ?? 0) > 0 ? (
                                                    itemInCart ? (
                                                        <div className="flex w-full min-w-0 items-center gap-2">
                                                            <Button variant="outline" size="icon" className="h-8 w-8 shrink-0" onClick={() => updateQuantity(lineKey, itemInCart.quantity - 1)}><MinusCircle className="h-4 w-4" /></Button>
                                                            <span className="min-w-0 flex-grow text-center font-bold">{itemInCart.quantity}</span>
                                                            <Button variant="outline" size="icon" className="h-8 w-8 shrink-0" onClick={() => updateQuantity(lineKey, itemInCart.quantity + 1)}><PlusCircle className="h-4 w-4" /></Button>
                                                            <Button variant="outline" size="icon" className="h-8 w-8 shrink-0" onClick={() => setNoteProduct(itemInCart)}><MessageSquare className="h-4 w-4" /></Button>
                                                        </div>
                                                    ) : (
                                                        <Button variant="outline" size="sm" className="h-9 w-full" onClick={() => addToCart(product)} disabled={!!activeOrder}>Tambah</Button>
                                                    )
                                                ) : (
                                                    <Button variant="outline" size="sm" className="h-9 w-full" disabled>Stok Habis</Button>
                                                )}
                                            </CardFooter>
                                        </Card>
                                    )})}
                                </div>
                            </section>
                        ))}
                    </div>
                 ) : products.length > 0 ? (
                    <div className="py-10 text-center text-muted-foreground">
                        <p className="font-semibold">Produk tidak ditemukan</p>
                        <p className="text-sm">Coba kata kunci lain, atau tampilkan semua produk.</p>
                        <Button variant="outline" className="mt-4" onClick={() => { setSearchQuery(''); setSelectedCategory(null); }}>Tampilkan Semua Produk</Button>
                    </div>
                 ) : (
                    <p className="text-center text-muted-foreground py-10">Belum ada produk untuk ditampilkan di katalog ini.</p>
                 )}
            </main>
        </div>

        {cartItemCount > 0 && (
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-20">
            <SheetTrigger asChild>
                <Button size="lg" className="rounded-full shadow-lg h-16 w-auto pl-4 pr-6">
                    <ShoppingCart className="h-7 w-7 mr-3"/>
                    <div className="text-left">
                        <p className="font-bold">{cartItemCount} Item</p>
                        <p className="text-xs">Rp {cartSubtotal.toLocaleString('id-ID')}</p>
                    </div>
                </Button>
            </SheetTrigger>
          </div>
        )}

        <SheetContent className="flex h-dvh w-full max-w-full flex-col overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle className="font-headline tracking-wider text-2xl">Pesanan Anda</SheetTitle>
          </SheetHeader>
            {cart.length > 0 ? (
                <>
                <ScrollArea className="my-4 max-h-[40dvh] shrink-0 pr-4 -mr-6">
                    <div className="space-y-4">
                        {pricedCart.map(item => (
                            <div key={cartLineKey(item.productId, item.variantId ?? null)} className="flex items-start gap-3 sm:gap-4">
                                <div className="min-w-0 flex-1">
                                    <p className="font-semibold">{item.productName}</p>
                                    {item.notes && (
                                        <p className="text-xs text-muted-foreground italic pl-2 border-l-2 ml-2 my-1">
                                            &quot;{item.notes}&quot;
                                        </p>
                                    )}
                                    <p className="text-sm text-muted-foreground">
                                        Rp {item.price.toLocaleString('id-ID')}
                                        {(item.normalPrice ?? item.price) > item.price && (
                                            <span className="ml-2 line-through">Rp {(item.normalPrice ?? 0).toLocaleString('id-ID')}</span>
                                        )}
                                        {priceSourceLabel(item.priceSource) && (
                                            <Badge variant="secondary" className="ml-2">{priceSourceLabel(item.priceSource)}</Badge>
                                        )}
                                    </p>
                                </div>
                                 <div className="flex items-center gap-2">
                                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => updateQuantity(cartLineKey(item.productId, item.variantId ?? null), item.quantity - 1)}><MinusCircle className="h-4 w-4" /></Button>
                                    <span className="font-bold text-center w-4">{item.quantity}</span>
                                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => updateQuantity(cartLineKey(item.productId, item.variantId ?? null), item.quantity + 1)}><PlusCircle className="h-4 w-4" /></Button>
                                </div>
                                <p className="font-mono text-sm w-20 text-right">Rp {(item.price * item.quantity).toLocaleString('id-ID')}</p>
                                 <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground" onClick={() => setNoteProduct(item)}><MessageSquare className="h-5 w-5" /></Button>
                            </div>
                        ))}
                    </div>
                </ScrollArea>
                <SheetFooter className="flex-col space-y-4 pt-4 border-t">
                    <div className="space-y-2">
                        <Label htmlFor="order-notes">Catatan Pesanan (Opsional)</Label>
                        <Textarea id="order-notes" value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} placeholder="Contoh: Tolong bungkus terpisah." />
                    </div>
                    <div className="space-y-1 text-sm">
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">Subtotal</span>
                            <span>Rp {cartSubtotal.toLocaleString('id-ID')}</span>
                        </div>
                         {taxAmount > 0 && (
                            <div className="flex justify-between">
                                <span className="text-muted-foreground flex items-center gap-1"><Percent className="h-3 w-3"/> Pajak ({store.financialSettings?.taxPercentage}%)</span>
                                <span>Rp {taxAmount.toLocaleString('id-ID')}</span>
                            </div>
                        )}
                        {serviceFeeAmount > 0 && (
                            <div className="flex justify-between">
                                <span className="text-muted-foreground flex items-center gap-1"><HandCoins className="h-3 w-3"/> Biaya Layanan ({store.financialSettings?.serviceFeePercentage}%)</span>
                                <span>Rp {serviceFeeAmount.toLocaleString('id-ID')}</span>
                            </div>
                        )}
                    </div>
                    <Separator />

                    <div className="flex justify-between font-bold text-lg">
                        <span>Total</span>
                        <span>Rp {totalAmount.toLocaleString('id-ID')}</span>
                    </div>
                     <div className="space-y-2">
                        <Label>Metode Pengambilan</Label>
                        <RadioGroup defaultValue="Ambil Sendiri" value={deliveryMethod} onValueChange={(value: 'Ambil Sendiri' | 'Dikirim Toko') => setDeliveryMethod(value)} className="grid grid-cols-2 gap-4">
                            <div>
                                <RadioGroupItem value="Ambil Sendiri" id="pickup" className="peer sr-only" />
                                <Label htmlFor="pickup" className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary">
                                    <ShoppingBag className="mb-3 h-6 w-6" />
                                    Ambil Sendiri
                                </Label>
                            </div>
                             <div>
                                <RadioGroupItem value="Dikirim Toko" id="delivery" className="peer sr-only" />
                                <Label htmlFor="delivery" className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary">
                                     <Car className="mb-3 h-6 w-6" />
                                    Dikirim Toko
                                </Label>
                            </div>
                        </RadioGroup>
                    </div>

                    {deliveryMethod === 'Dikirim Toko' && (
                        <div className="space-y-2">
                            <Label htmlFor="delivery-address">Alamat Pengiriman</Label>
                            {loggedInCustomer?.address ? (
                                <div className="p-3 rounded-md border bg-secondary">
                                    <p className="text-sm">{loggedInCustomer.address}</p>
                                    <Button variant="link" size="sm" className="p-0 h-auto" onClick={() => setIsAddressDialogOpen(true)}>Ubah Alamat</Button>
                                </div>
                            ) : (
                                <Button variant="outline" onClick={() => setIsAddressDialogOpen(true)}>Lengkapi Alamat Pengiriman</Button>
                            )}
                        </div>
                    )}
                     <div className="space-y-2">
                        <Label>Metode Pembayaran</Label>
                         <RadioGroup defaultValue="Bayar di Kasir" value={paymentMethod} onValueChange={(value: 'Bayar di Kasir' | 'QRIS') => setPaymentMethod(value)} className="grid grid-cols-2 gap-4">
                            <div>
                                <RadioGroupItem value="Bayar di Kasir" id="cashier" className="peer sr-only" />
                                <Label htmlFor="cashier" className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary">
                                    <HandCoins className="mb-3 h-6 w-6" />
                                    Bayar di Kasir
                                </Label>
                            </div>
                             <div>
                                <RadioGroupItem value="QRIS" id="qris" className="peer sr-only" disabled={!store.qrisPayload && !store.qrisImageUrl} />
                                <Label htmlFor="qris" className={cn("flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4", (store.qrisPayload || store.qrisImageUrl) ? "hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary" : "opacity-50 cursor-not-allowed")}>
                                     <QrCode className="mb-3 h-6 w-6" />
                                    QRIS
                                </Label>
                            </div>
                        </RadioGroup>
                    </div>
                    {loggedInCustomer ? (
                         <Button className="w-full" onClick={handleCreateOrder} disabled={isSubmittingOrder}>
                           {isSubmittingOrder ? <Loader className="animate-spin" /> : <Receipt className="mr-2 h-4 w-4"/>}
                           Konfirmasi & Kirim Pesanan
                         </Button>
                    ) : (
                         <Alert>
                            <Store className="h-4 w-4" />
                            <AlertTitle>Langkah Berikutnya</AlertTitle>
                            <AlertDescription>
                                <Button variant="link" className="p-0 h-auto" onClick={() => {
                                    // Close the sheet before opening the dialog
                                    const closeButton = document.querySelector('button[aria-label="Close"]');
                                    if(closeButton instanceof HTMLElement) closeButton.click();
                                    setIsAuthDialogOpen(true)
                                }}>Masuk atau daftar</Button> untuk mengirim pesanan ini ke kasir.
                            </AlertDescription>
                        </Alert>
                    )}
                </SheetFooter>
                </>
            ) : (
                <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-center">
                    <ShoppingCart className="h-16 w-16 mb-4" />
                    <p className="font-semibold">Keranjang Anda Kosong</p>
                    <p className="text-sm">Tambahkan item dari menu untuk memulai.</p>
                </div>
            )}
        </SheetContent>
        </Sheet>

        {store && currentProductContext && (
            <CatalogAIChat
                store={store}
                productContext={currentProductContext}
                open={isChatOpen}
                onOpenChange={setIsChatOpen}
                initialQuestion={initialChatQuestion}
            />
        )}

        {store && <CustomerAuthDialog
            open={isAuthDialogOpen}
            onOpenChange={setIsAuthDialogOpen}
            storeId={store.id}
            onLoginSuccess={handleLoginSuccess}
        />}

        {loggedInCustomer && (
            <AddressDialog
                open={isAddressDialogOpen}
                onOpenChange={setIsAddressDialogOpen}
                currentAddress={loggedInCustomer.address || ''}
                currentLat={loggedInCustomer.latitude}
                currentLng={loggedInCustomer.longitude}
                onSave={handleSaveAddress}
            />
        )}

        {noteProduct && (
            <NoteDialog
                open={!!noteProduct}
                onOpenChange={() => setNoteProduct(null)}
                note={noteProduct.notes || ''}
                onSave={(newNote) => handleNoteSave(cartLineKey(noteProduct.productId, noteProduct.variantId ?? null), newNote)}
            />
        )}

        {store && (store.qrisPayload || store.qrisImageUrl) && (
            <QrisPaymentDialog
                open={isQrisDialogOpen}
                onOpenChange={setIsQrisDialogOpen}
                store={store}
                amount={activeOrder ? Math.max(0, activeOrder.totalAmount - (activeOrder.paidAmount ?? 0)) : totalAmount}
                reference={activeOrder?.orderCode}
            />
        )}

        <ProductDetailDialog
            product={selectedProductDetail}
            open={!!selectedProductDetail}
            onOpenChange={() => setSelectedProductDetail(null)}
        />
        </>
    );
}
