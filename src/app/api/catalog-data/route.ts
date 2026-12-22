

import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';

export async function GET(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  const slug = req.nextUrl.searchParams.get('slug');

  if (!slug) {
    return NextResponse.json({ error: 'Parameter slug diperlukan.' }, { status: 400 });
  }

  try {
    const storesRef = db.collection('stores');
    const querySnapshot = await storesRef.where('catalogSlug', '==', slug).limit(1).get();

    if (querySnapshot.empty) {
      return NextResponse.json({ error: 'Katalog tidak ditemukan.' }, { status: 404 });
    }
    
    const storeDocSnapshot = querySnapshot.docs[0];
    const storeId = storeDocSnapshot.id;
    const storeData = storeDocSnapshot.data();

    // Re-enable subscription check
    const now = new Date();
    const expiryDate = storeData?.catalogSubscriptionExpiry ? new Date(storeData.catalogSubscriptionExpiry) : null;
    if (!expiryDate || expiryDate < now) {
        return NextResponse.json({ error: 'Katalog saat ini tidak tersedia atau langganan telah berakhir.' }, { status: 403 });
    }

    const productsPromise = db.collection('stores').doc(storeId).collection('products')
      .orderBy('name')
      .get();
      
    const promotionsPromise = db.collection('stores').doc(storeId).collection('redemptionOptions')
        .where('isActive', '==', true)
        .get();

    const [productsSnapshot, promotionsSnapshot] = await Promise.all([productsPromise, promotionsPromise]);
      
    // Katalog menampilkan stok TERSEDIA (fisik - reservasi pending
    // aktif) per produk dan per varian agar pelanggan tidak memesan
    // unit yang sudah ditahan. Harga pokok/supplier tidak pernah
    // dikirim ke katalog publik.
    const products = productsSnapshot.docs.map(doc => {
      const data = { ...doc.data() };
      delete data.costPrice;
      delete data.supplierId;
      const stock = typeof data.stock === 'number' ? data.stock : 0;
      const reserved = typeof data.reservedStock === 'number' ? data.reservedStock : 0;
      const variants = Array.isArray(data.variants)
        ? data.variants.map((variant: Record<string, unknown>) => {
            const variantStock = typeof variant.stock === 'number' ? variant.stock : 0;
            const variantReserved =
              typeof variant.reservedStock === 'number' ? variant.reservedStock : 0;
            return {
              ...variant,
              stock: Math.max(0, variantStock - variantReserved),
              reservedStock: variantReserved,
            };
          })
        : data.variants;
      return {
        id: doc.id,
        ...data,
        variants,
        stock: Math.max(0, stock - reserved),
        reservedStock: reserved,
      };
    });

    const promotions = promotionsSnapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
    }));


    const catalogData = {
      store: {
        id: storeId,
        name: storeData?.name,
        description: storeData?.description,
        logoUrl: storeData?.logoUrl,
        qrisImageUrl: storeData?.qrisImageUrl,
        qrisPayload: storeData?.qrisPayload,
        qrisMerchantName: storeData?.qrisMerchantName,
        theme: storeData?.theme,
        socialLinks: storeData?.socialLinks,
        location: storeData?.location,
        financialSettings: storeData?.financialSettings,
      },
      products,
      promotions,
    };

    return NextResponse.json(catalogData);

  } catch (error) {
    console.error('Error fetching catalog data:', error);
    return NextResponse.json({ error: 'Terjadi kesalahan internal saat memuat katalog.' }, { status: 500 });
  }
}
