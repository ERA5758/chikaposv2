
'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { productCategories } from '@/lib/types';
import type { UserRole, Store, Product } from '@/lib/types';
import * as React from 'react';
import { Loader, ScanBarcode, Upload, Sparkles } from 'lucide-react';
import { BarcodeScanner } from './barcode-scanner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { storage, auth } from '@/lib/firebase';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { uploadImageToR2, isR2NotConfigured, prepareImageForUpload } from '@/lib/upload-image';
import Image from 'next/image';
import { Textarea } from '../ui/textarea';
import { useDashboard } from '@/contexts/dashboard-context';
import { AIConfirmationDialog } from './ai-confirmation-dialog';
import { DescriptionGeneratorOutput } from '@/ai/flows/description-generator';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { PricingFields, VariantsEditor, type PricingDraft } from './variant-pricing-editor';
import type { ProductVariant } from '@/lib/pricing';
import { productMutation } from '@/lib/pending-order-client';


const FormSchema = z.object({
  name: z.string().min(2, { message: 'Nama harus minimal 2 karakter.' }),
  category: z.enum(productCategories),
  description: z.string().optional(),
  barcode: z.string().optional(),
  price: z.coerce.number().min(0, "Harga harus diisi"),
  costPrice: z.coerce.number().min(0).optional(),
  brand: z.string().min(2, { message: 'Merek harus minimal 2 karakter.' }),
  stock: z.coerce.number().min(0).optional(),
  minStock: z.coerce.number().min(0).optional(),
});

type FormValues = z.infer<typeof FormSchema>;

type EditProductFormProps = {
  setDialogOpen: (open: boolean) => void;
  userRole: UserRole;
  onProductUpdated: () => void;
  activeStore: Store;
  product: Product;
};

export function EditProductForm({ setDialogOpen, userRole, onProductUpdated, activeStore, product }: EditProductFormProps) {
  const { toast } = useToast();
  const [isScannerOpen, setIsScannerOpen] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(false);
  const [imageFile, setImageFile] = React.useState<File | null>(null);
  const [imagePreview, setImagePreview] = React.useState<string | null>(product.imageUrl);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [useVariants, setUseVariants] = React.useState((product.variants?.length ?? 0) > 0);
  const [variants, setVariants] = React.useState<ProductVariant[]>(product.variants ?? []);
  const [pricing, setPricing] = React.useState<PricingDraft>({
    wholesaleTiers: product.wholesaleTiers ?? [],
    memberPrices: product.memberPrices ?? {},
  });
  const { dashboardData } = useDashboard();
  const { feeSettings, products } = dashboardData;

  
  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: {
      name: product.name,
      barcode: product.attributes.barcode,
      price: product.price,
      costPrice: product.costPrice,
      brand: product.attributes.brand,
      category: product.category,
      description: product.description || '',
      stock: product.stock,
      minStock: product.minStock ?? 0,
    },
  });

  const handleBarcodeScanned = (barcode: string) => {
    form.setValue('barcode', barcode);
    toast({
      title: 'Barcode Terbaca!',
      description: `SKU ${barcode} telah diisi.`,
    });
    setIsScannerOpen(false);
  };
  
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setImageFile(file);
      setImagePreview(URL.createObjectURL(file));
    }
  };

  const handleGenerateDescription = async (): Promise<DescriptionGeneratorOutput> => {
    if (!auth.currentUser || !products) throw new Error("Not authenticated or products not loaded.");
    const idToken = await auth.currentUser.getIdToken(true);
    const topSelling = products.slice(0, 5).map(p => p.name).filter(name => name !== product.name);

    const response = await fetch('/api/ai/description-generator', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        productName: form.getValues('name'),
        category: form.getValues('category'),
        topSellingProducts: topSelling,
      }),
    });
    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error || 'Failed to generate description.');
    }
    return response.json();
  };


  async function onSubmit(data: FormValues) {
    if (useVariants && variants.length === 0) {
        toast({ variant: 'destructive', title: 'Varian Kosong', description: 'Tambahkan minimal satu varian, atau matikan produk bervarian.'});
        return;
    }
    setIsLoading(true);

    try {
        let imageUrl = product.imageUrl;

        // If a new image file is selected, upload it
        if (imageFile) {
            // R2 lewat server (kompres WebP di perangkat); Firebase
            // Storage hanya bila env R2_* di server belum lengkap.
            // URL gambar lama (Firebase) tetap dipakai bila tidak diganti.
            try {
                imageUrl = await uploadImageToR2(imageFile, 'products', activeStore.id);
            } catch (e) {
                if (!isR2NotConfigured(e)) throw e;
                // Jalur cadangan tetap memakai hasil kompres yang sama
                // (maks 800px WebP), bukan file asli.
                const prepared = await prepareImageForUpload(imageFile, 'products');
                const safeFileName = `${Date.now()}-${Math.random().toString(36).substring(2)}.${prepared.extension}`;
                const imageRef = ref(storage, `products/${activeStore.id}/${safeFileName}`);
                await uploadBytes(imageRef, prepared.blob, { contentType: prepared.contentType });
                imageUrl = await getDownloadURL(imageRef);
            }
        }

        // Simpan lewat API server: reservedStock dipertahankan dari
        // database, stok tidak bisa di bawah reservasi, struktur
        // varian terkunci selama ada pending aktif, SKU/barcode unik.
        await productMutation({
            action: 'update',
            storeId: activeStore.id,
            productId: product.id,
            name: data.name,
            category: data.category,
            description: data.description || '',
            brand: data.brand,
            barcode: data.barcode || '',
            price: data.price,
            costPrice: (userRole === 'admin') ? data.costPrice : undefined,
            stock: data.stock,
            minStock: data.minStock ?? 0,
            imageUrl: imageUrl,
            variants: useVariants ? variants : [],
            wholesaleTiers: useVariants ? [] : pricing.wholesaleTiers,
            memberPrices: useVariants ? {} : pricing.memberPrices,
        });
        
        toast({
            title: 'Produk Berhasil Diperbarui!',
            description: `${data.name} telah diperbarui.`,
        });

        onProductUpdated();
        setDialogOpen(false);

    } catch (error) {
        console.error("Error updating product:", error);
        toast({
            variant: 'destructive',
            title: 'Gagal Memperbarui Produk',
            description: (error as Error).message || 'Terjadi kesalahan saat menyimpan perubahan. Silakan coba lagi.',
        });
    } finally {
        setIsLoading(false);
    }
  }

  return (
    <>
    <div className="max-h-[80vh] overflow-y-auto pr-6 pl-2 -mr-6 -ml-2">
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <FormItem>
            <FormLabel>Foto Produk</FormLabel>
            <div 
                className="mt-2 flex justify-center items-center w-full h-48 rounded-md border-2 border-dashed border-input cursor-pointer bg-secondary/50 hover:bg-secondary/70"
                onClick={() => fileInputRef.current?.click()}
            >
                {imagePreview ? (
                    <Image src={imagePreview} alt="Pratinjau produk" width={192} height={192} className="h-full w-full object-contain rounded-md" unoptimized/>
                ) : (
                    <div className="text-center text-muted-foreground">
                        <Upload className="mx-auto h-10 w-10" />
                        <p>Klik untuk memilih gambar</p>
                    </div>
                )}
            </div>
            <FormControl>
                <Input 
                    ref={fileInputRef}
                    type="file" 
                    className="hidden" 
                    onChange={handleFileChange}
                    accept="image/png, image/jpeg, image/webp"
                />
            </FormControl>
            <FormMessage />
          </FormItem>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Nama Produk</FormLabel>
                <FormControl>
                  <Input placeholder="e.g., T-Shirt Polos" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="brand"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Merek</FormLabel>
                <FormControl>
                  <Input placeholder="e.g., Merek Anda" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="category"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Kategori</FormLabel>
                <Select onValueChange={field.onChange} defaultValue={field.value}>
                  <FormControl>
                    <SelectTrigger>
                      <SelectValue placeholder="Pilih Kategori" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {productCategories.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {cat}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
           <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Deskripsi (Opsional)</FormLabel>
                  <div className="flex items-start gap-2">
                    <FormControl>
                      <Textarea placeholder="Contoh: T-shirt katun berkualitas tinggi..." {...field} />
                    </FormControl>
                    <AIConfirmationDialog
                        featureName="Deskripsi Produk"
                        featureDescription="Chika AI akan membuat deskripsi yang menarik untuk produk ini berdasarkan nama dan kategorinya."
                        feeSettings={feeSettings}
                        onConfirm={handleGenerateDescription}
                        onSuccess={(result) => {
                            form.setValue('description', result.description);
                            toast({ title: "Deskripsi Dibuat!", description: "Deskripsi telah diisi. Jangan lupa simpan perubahan."});
                        }}
                    >
                        <Button variant="outline" size="icon" type="button">
                            <Sparkles className="h-4 w-4"/>
                        </Button>
                    </AIConfirmationDialog>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
          <FormField
            control={form.control}
            name="barcode"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Barcode (SKU)</FormLabel>
                  <div className="flex gap-2">
                      <FormControl>
                          <Input placeholder="e.g., 899..." {...field} />
                      </FormControl>
                      <Button variant="outline" size="icon" type="button" onClick={() => setIsScannerOpen(true)}>
                          <ScanBarcode className="h-4 w-4" />
                          <span className="sr-only">Scan Barcode</span>
                      </Button>
                  </div>
                <FormMessage />
              </FormItem>
            )}
          />
          
          {(userRole === 'admin') && (
              <FormField
                  control={form.control}
                  name="costPrice"
                  render={({ field }) => (
                  <FormItem>
                      <FormLabel>Harga Pokok (Rp)</FormLabel>
                      <FormControl>
                      <Input type="number" {...field} />
                      </FormControl>
                      <FormMessage />
                  </FormItem>
                  )}
              />
          )}
          
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label htmlFor="edit-use-variants">Produk bervarian</Label>
              <p className="text-xs text-muted-foreground">Ukuran/warna/dll, tiap varian harga &amp; stok sendiri.</p>
            </div>
            <Switch id="edit-use-variants" checked={useVariants} onCheckedChange={setUseVariants} />
          </div>

          {useVariants ? (
            <VariantsEditor variants={variants} onChange={setVariants} />
          ) : (
            <>
          <FormField
              control={form.control}
              name="price"
              render={({ field }) => (
                  <FormItem>
                  <FormLabel>Harga Jual (Rp)</FormLabel>
                  <FormControl>
                      <Input type="number" {...field} />
                  </FormControl>
                  <FormMessage />
                  </FormItem>
              )}
          />

          <FormField
              control={form.control}
              name="stock"
              render={({ field }) => (
                  <FormItem>
                  <FormLabel>
                    Stok Fisik{(product.reservedStock ?? 0) > 0 ? ` (direservasi pending: ${product.reservedStock})` : ''}
                  </FormLabel>
                  <FormControl>
                      <Input type="number" {...field} />
                  </FormControl>
                  <FormMessage />
                  </FormItem>
              )}
          />


        <FormField
            control={form.control}
            name="minStock"
            render={({ field }) => (
                <FormItem>
                <FormLabel>Stok Minimum (peringatan menipis, 0 = tidak dipantau)</FormLabel>
                <FormControl>
                    <Input type="number" min={0} {...field} />
                </FormControl>
                <FormMessage />
                </FormItem>
            )}
        />

        <PricingFields value={pricing} onChange={setPricing} />
            </>
          )}
          
          <Button type="submit" className="w-full" disabled={isLoading}>
            {isLoading && <Loader className="mr-2 h-4 w-4 animate-spin" />}
            Simpan Perubahan
          </Button>
        </form>
      </Form>
    </div>
    
      <Dialog open={isScannerOpen} onOpenChange={setIsScannerOpen}>
        <DialogContent className="sm:max-w-[425px] md:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-headline tracking-wider">Scan Barcode</DialogTitle>
            <DialogDescription>
              Arahkan kamera ke barcode produk untuk mengambil SKU.
            </DialogDescription>
          </DialogHeader>
          <BarcodeScanner onScan={handleBarcodeScanned} />
        </DialogContent>
      </Dialog>
    </>
  );
}
