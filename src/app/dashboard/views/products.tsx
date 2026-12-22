
'use client';

import * as React from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { Product, ProductCategory } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ListFilter, MoreHorizontal, PlusCircle, Search, Loader2, Sparkles, MessageSquare, Edit, Trash2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from '@/components/ui/dialog';
import { AddProductForm } from '@/components/dashboard/add-product-form';
import { EditProductForm } from '@/components/dashboard/edit-product-form';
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
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useAuth } from '@/contexts/auth-context';
import { useDashboard } from '@/contexts/dashboard-context';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { AIConfirmationDialog } from '@/components/dashboard/ai-confirmation-dialog';
import { DescriptionGeneratorOutput } from '@/ai/flows/description-generator';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { productMutation } from '@/lib/pending-order-client';
import { hasVariants, productAvailableStock, productDisplayPrice } from '@/lib/pricing';
import { lowStockUnits } from '@/lib/cashier';

function StockInput({ product, onStockChange, isUpdating }: { product: Product; onStockChange: (productId: string, newStock: number) => void; isUpdating: boolean; }) {
  const [currentStock, setCurrentStock] = React.useState(product.stock);

  React.useEffect(() => {
    // Sync with external changes
    setCurrentStock(product.stock);
  }, [product.stock]);

  const handleBlur = () => {
    if (currentStock !== product.stock) {
      onStockChange(product.id, currentStock);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (currentStock !== product.stock) {
        onStockChange(product.id, currentStock);
      }
      (e.target as HTMLInputElement).blur();
    }
  };

  const getStockColorClass = (stock: number): string => {
    if (stock < 3) return 'text-destructive';
    if (stock < 10) return 'text-yellow-500';
    if (stock < 20) return '';
    return 'text-green-600';
  };

  return (
    <div className="flex items-center justify-center">
      {isUpdating ?
        <Loader2 className="h-4 w-4 animate-spin mx-auto" /> :
        <Input
          type="number"
          value={currentStock}
          onBlur={handleBlur}
          onChange={(e) => setCurrentStock(Number(e.target.value))}
          onKeyDown={handleKeyDown}
          onFocus={(e) => e.target.select()}
          className={cn('w-20 h-7 text-center', getStockColorClass(currentStock))}
        />
      }
    </div>
  );
}

function ProductDetailsDialog({ 
    product, 
    open, 
    onOpenChange, 
    userRole, 
    storeName,
    onEdit,
    onDelete
}: { 
    product: Product; 
    open: boolean; 
    onOpenChange: (open: boolean) => void; 
    userRole: 'admin' | 'cashier'; 
    storeName: string;
    onEdit: (product: Product) => void;
    onDelete: (product: Product) => void;
}) {
  if (!product) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-headline tracking-wider">{product.name}</DialogTitle>
          <DialogDescription>
            SKU: {product.attributes.barcode || 'N/A'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-4 text-sm max-h-[60vh] overflow-y-auto pr-4 -mr-4">
          <p><strong>Merek:</strong> {product.attributes.brand}</p>
          <div className="flex items-center gap-1"><strong>Kategori:</strong> <Badge variant="outline">{product.category}</Badge></div>
          <p><strong>Stok fisik di {storeName}:</strong> {product.stock}
            {(product.reservedStock ?? 0) > 0 && (
              <> (direservasi pending order: {product.reservedStock}, tersedia: {Math.max(0, product.stock - (product.reservedStock ?? 0))})</>
            )}
          </p>
          {(product.minStock ?? 0) > 0 && <p><strong>Stok minimum:</strong> {product.minStock}</p>}
          {userRole === 'admin' && <p><strong>Harga Pokok:</strong> Rp {product.costPrice.toLocaleString('id-ID')}</p>}
          <p><strong>Harga Jual:</strong> {hasVariants(product) ? `mulai Rp ${productDisplayPrice(product).toLocaleString('id-ID')}` : `Rp ${product.price.toLocaleString('id-ID')}`}</p>
          {hasVariants(product) && (
            <div className="space-y-1">
              <p><strong>Varian:</strong></p>
              {(product.variants ?? []).map((variant) => (
                <p key={variant.id} className="text-muted-foreground">
                  {variant.name}
                  {variant.sku ? ` (${variant.sku})` : ''} — Rp {variant.price.toLocaleString('id-ID')},
                  stok {variant.stock}
                  {(variant.reservedStock ?? 0) > 0 ? ` (direservasi ${variant.reservedStock})` : ''}
                  {(variant.minStock ?? 0) > 0 ? `, stok minimum ${variant.minStock}` : ''}
                  {(variant.wholesaleTiers?.length ?? 0) > 0
                    ? `, grosir ${variant.wholesaleTiers!.map((t) => `≥${t.minQty}: Rp ${t.price.toLocaleString('id-ID')}`).join(', ')}`
                    : ''}
                </p>
              ))}
            </div>
          )}
          {!hasVariants(product) && (product.wholesaleTiers?.length ?? 0) > 0 && (
            <p><strong>Harga grosir:</strong> {product.wholesaleTiers!.map((t) => `≥${t.minQty}: Rp ${t.price.toLocaleString('id-ID')}`).join(', ')}</p>
          )}
          {!hasVariants(product) && product.memberPrices && Object.keys(product.memberPrices).length > 0 && (
            <p><strong>Harga member:</strong> {Object.entries(product.memberPrices).map(([tier, price]) => `${tier} Rp ${Number(price).toLocaleString('id-ID')}`).join(', ')}</p>
          )}
          {product.description && (
             <div>
                <p><strong>Deskripsi:</strong></p>
                <p className="text-muted-foreground whitespace-pre-wrap">{product.description}</p>
             </div>
          )}
        </div>
        <DialogFooter>
            <Button variant="outline" onClick={() => onEdit(product)}>
                <Edit className="mr-2 h-4 w-4"/>
                Ubah
            </Button>
            <Button variant="destructive" onClick={() => onDelete(product)}>
                <Trash2 className="mr-2 h-4 w-4"/>
                Hapus
            </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


export default function Products() {
  const { currentUser, activeStore } = useAuth();
  const { dashboardData, isLoading, refreshData } = useDashboard();
  const { products, feeSettings } = dashboardData || {};
  
  const userRole: 'admin' | 'cashier' = currentUser?.role === 'admin' ? 'admin' : 'cashier';
  const isAdmin = userRole === 'admin';

  const [isAddDialogOpen, setIsAddDialogOpen] = React.useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = React.useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = React.useState(false);
  const [isDetailsDialogOpen, setIsDetailsDialogOpen] = React.useState(false);

  const [selectedProduct, setSelectedProduct] = React.useState<Product | null>(null);
  const [updatingStock, setUpdatingStock] = React.useState<string | null>(null);
  const [stockAdjust, setStockAdjust] = React.useState<{ product: Product; newStock: number } | null>(null);
  const [stockAdjustReason, setStockAdjustReason] = React.useState('');
  const { toast } = useToast();

  const [searchTerm, setSearchTerm] = React.useState('');
  const [selectedCategories, setSelectedCategories] = React.useState<Set<ProductCategory>>(new Set());
  
  const currentStoreId = activeStore?.id;


  // Ubah stok inline = penyesuaian manual: alasan wajib, tercatat
  // di riwayat stok (menu Stok & Opname).
  const handleStockChange = (productId: string, newStock: number) => {
    if (!currentStoreId || newStock < 0) return;
    const product = products?.find(p => p.id === productId);
    if (!product) return;
    const reserved = product.reservedStock ?? 0;
    if (newStock < reserved) {
      toast({
        variant: 'destructive',
        title: 'Stok di bawah reservasi',
        description: `${reserved} unit sedang direservasi pending order aktif; stok fisik tidak bisa lebih kecil dari itu.`,
      });
      refreshData();
      return;
    }
    setStockAdjustReason('');
    setStockAdjust({ product, newStock });
  };

  const confirmStockChange = async () => {
    if (!stockAdjust || !currentStoreId) return;
    if (stockAdjustReason.trim().length < 3) {
      toast({ variant: 'destructive', title: 'Alasan wajib diisi', description: 'Penyesuaian stok manual harus beralasan.' });
      return;
    }
    const { product, newStock } = stockAdjust;
    setUpdatingStock(product.id);
    try {
      await productMutation({ action: 'stock', storeId: currentStoreId, productId: product.id, stock: newStock, reason: stockAdjustReason.trim() });
      toast({
          title: 'Stok Disesuaikan',
          description: `${product.name} menjadi ${newStock}. Tercatat di riwayat stok.`,
      });
      setStockAdjust(null);
      refreshData();
    } catch (error) {
      console.error("Error updating stock:", error);
      toast({
        variant: 'destructive',
        title: 'Gagal Memperbarui Stok',
        description: (error as Error).message || 'Terjadi kesalahan. Coba lagi.',
      });
      refreshData();
    } finally {
      setTimeout(() => setUpdatingStock(null), 500);
    }
  };


  const handleEditClick = (product: Product) => {
    setSelectedProduct(product);
    setIsDetailsDialogOpen(false); // Close details dialog if open
    setIsEditDialogOpen(true);
  };

  const handleDeleteClick = (product: Product) => {
    setSelectedProduct(product);
    setIsDetailsDialogOpen(false); // Close details dialog if open
    setIsDeleteDialogOpen(true);
  };
  
  const handleConfirmDelete = async () => {
    if (!selectedProduct || !currentStoreId) return;
    
    try {
        await productMutation({ action: 'delete', storeId: currentStoreId, productId: selectedProduct.id });
        toast({
            title: 'Produk Dihapus!',
            description: `Produk "${selectedProduct.name}" telah berhasil dihapus.`,
        });
        refreshData();
    } catch (error) {
        toast({
            variant: 'destructive',
            title: 'Gagal Menghapus Produk',
            description: (error as Error).message || 'Terjadi kesalahan saat menghapus produk dari database.'
        });
        console.error("Error deleting product:", error);
    } finally {
        setIsDeleteDialogOpen(false);
        setSelectedProduct(null);
    }
  }


  const handleDataUpdate = () => {
    refreshData();
  }
  
  const handleCategoryFilterChange = (category: ProductCategory) => {
    setSelectedCategories(prev => {
        const newCategories = new Set(prev);
        if (newCategories.has(category)) {
            newCategories.delete(category);
        } else {
            newCategories.add(category);
        }
        return newCategories;
    });
  };

  const filteredProducts = React.useMemo(() => {
    if (!products) return [];
    const needle = searchTerm.toLowerCase();
    return products.filter(product => {
      const matchesSearch =
        product.name.toLowerCase().includes(needle) ||
        (product.attributes.barcode ?? '').toLowerCase().includes(needle) ||
        (product.variants ?? []).some(
          (variant) =>
            variant.name.toLowerCase().includes(needle) ||
            (variant.sku ?? '').toLowerCase().includes(needle) ||
            (variant.barcode ?? '').toLowerCase().includes(needle),
        );
      const matchesCategory = selectedCategories.size === 0 || selectedCategories.has(product.category);
      return matchesSearch && matchesCategory;
    });
  }, [products, searchTerm, selectedCategories]);

  const availableCategories = React.useMemo(() => {
    if (!products) return [];
    const categories = new Set(products.map(p => p.category));
    return Array.from(categories).sort();
  }, [products]);
  
  const handleRowClick = (product: Product) => {
    setSelectedProduct(product);
    setIsDetailsDialogOpen(true);
  };

  return (
    <TooltipProvider>
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div>
              <CardTitle className="font-headline tracking-wider">
                Daftar Produk
              </CardTitle>
              <CardDescription>
                Kelola inventaris produk di toko {activeStore?.name || 'Anda'}.
              </CardDescription>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <div className="relative w-full max-w-xs">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="search"
                  placeholder="Cari produk..."
                  className="pl-8"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-10 gap-1">
                    <ListFilter className="h-3.5 w-3.5" />
                    <span className="sr-only sm:not-sr-only sm:whitespace-nowrap">
                      Filter
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Filter berdasarkan kategori</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <ScrollArea className="h-48">
                  {availableCategories.map(category => (
                    <DropdownMenuCheckboxItem 
                        key={category}
                        checked={selectedCategories.has(category)}
                        onSelect={(e) => e.preventDefault()} // prevent menu from closing
                        onClick={() => handleCategoryFilterChange(category)}
                    >
                        {category}
                    </DropdownMenuCheckboxItem>
                  ))}
                  </ScrollArea>
                </DropdownMenuContent>
              </DropdownMenu>
              
              {isAdmin && (
                <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                    <DialogTrigger asChild>
                    <Button size="sm" className="h-10 gap-1" disabled={!activeStore}>
                        <PlusCircle className="h-3.5 w-3.5" />
                        <span className="sr-only sm:not-sr-only sm:whitespace-nowrap">
                        Tambah Produk
                        </span>
                    </Button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle className="font-headline tracking-wider">
                        Tambah Produk Baru
                        </DialogTitle>
                        <DialogDescription>
                        Menambahkan produk baru ke inventaris {activeStore?.name}.
                        </DialogDescription>
                    </DialogHeader>
                    {activeStore && <AddProductForm 
                        setDialogOpen={setIsAddDialogOpen} 
                        userRole={userRole} 
                        onProductAdded={handleDataUpdate}
                        activeStore={activeStore}
                    />}
                    </DialogContent>
                </Dialog>
              )}
              
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nama</TableHead>
                <TableHead className="hidden md:table-cell">Kategori</TableHead>
                <TableHead className="text-center">Stok</TableHead>
                <TableHead className="text-right hidden md:table-cell">Harga</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-5 w-3/4" /></TableCell>
                    <TableCell className="hidden md:table-cell"><Skeleton className="h-6 w-20" /></TableCell>
                    <TableCell className="text-center"><Skeleton className="h-8 w-24 mx-auto" /></TableCell>
                    <TableCell className="text-right hidden md:table-cell"><Skeleton className="h-5 w-20 ml-auto" /></TableCell>
                  </TableRow>
                ))
              ) : (
                filteredProducts.map((product) => (
                  <TableRow key={product.id} className="cursor-pointer" onClick={() => handleRowClick(product)}>
                    <TableCell className="font-medium">
                      {product.name}
                      {hasVariants(product) && (
                        <Badge variant="secondary" className="ml-2">{product.variants!.length} varian</Badge>
                      )}
                      {lowStockUnits([product]).length > 0 && (
                        <Badge variant="destructive" className="ml-2">Stok menipis</Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant="outline">{product.category}</Badge>
                    </TableCell>
                    <TableCell className="text-center font-mono" onClick={(e) => e.stopPropagation()}>
                       {hasVariants(product) ? (
                         <span title="Stok per varian diubah lewat form produk">
                           {product.stock}
                           <span className="block text-xs text-muted-foreground">tersedia {productAvailableStock(product)}</span>
                         </span>
                       ) : isAdmin ? (
                         <StockInput
                          product={product}
                          onStockChange={handleStockChange}
                          isUpdating={updatingStock === product.id}
                         />
                       ) : (
                         product.stock
                       )}
                    </TableCell>
                    <TableCell className="text-right hidden md:table-cell">
                      {hasVariants(product) ? 'mulai ' : ''}Rp {productDisplayPrice(product).toLocaleString('id-ID')}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
  
      {selectedProduct && isDetailsDialogOpen && activeStore && (
          <ProductDetailsDialog
            product={selectedProduct}
            open={isDetailsDialogOpen}
            onOpenChange={setIsDetailsDialogOpen}
            userRole={userRole}
            storeName={activeStore.name}
            onEdit={handleEditClick}
            onDelete={handleDeleteClick}
          />
      )}
  
      {selectedProduct && isEditDialogOpen && activeStore && (
          <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
              <DialogContent className="sm:max-w-md">
                  <DialogHeader>
                  <DialogTitle className="font-headline tracking-wider">Ubah Produk</DialogTitle>
                  <DialogDescription>Perbarui detail untuk {selectedProduct.name}.</DialogDescription>
                  </DialogHeader>
                  <EditProductForm 
                  setDialogOpen={setIsEditDialogOpen} 
                  userRole={userRole} 
                  onProductUpdated={handleDataUpdate}
                  activeStore={activeStore}
                  product={selectedProduct}
                  />
              </DialogContent>
          </Dialog>
      )}
  
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
      <AlertDialogContent>
          <AlertDialogHeader>
          <AlertDialogTitle>Anda Yakin?</AlertDialogTitle>
          <AlertDialogDescription>
              Tindakan ini tidak dapat dibatalkan. Ini akan menghapus produk secara permanen: <br />
              <span className="font-bold">&quot;{selectedProduct?.name}&quot;</span>.
          </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setSelectedProduct(null)}>Batal</AlertDialogCancel>
          <AlertDialogAction
              onClick={handleConfirmDelete}
              className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
          >
              Ya, Hapus
          </AlertDialogAction>
          </AlertDialogFooter>
      </AlertDialogContent>
      </AlertDialog>
    </div>
    <Dialog open={!!stockAdjust} onOpenChange={(open) => { if (!open) { setStockAdjust(null); refreshData(); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-headline tracking-wider">Penyesuaian Stok Manual</DialogTitle>
          <DialogDescription>
            {stockAdjust ? `${stockAdjust.product.name}: stok ${stockAdjust.product.stock} → ${stockAdjust.newStock}. Alasan wajib dan tercatat di riwayat stok.` : ''}
          </DialogDescription>
        </DialogHeader>
        <Input
          placeholder="Alasan, mis. barang rusak / salah input"
          value={stockAdjustReason}
          onChange={(e) => setStockAdjustReason(e.target.value)}
          autoFocus
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => { setStockAdjust(null); refreshData(); }}>Batal</Button>
          <Button onClick={confirmStockChange} disabled={stockAdjustReason.trim().length < 3}>Simpan penyesuaian</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </TooltipProvider>
  );
}
