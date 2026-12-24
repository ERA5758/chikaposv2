export type { MemberPrices, MemberTier, PriceSource, ProductVariant, WholesaleTier } from './pricing';
export type {
  CashierShift,
  CashMovement,
  CashMovementKind,
  ExchangeItem,
  MoneyMethod,
  ReturnCondition,
  ReturnItem,
  ReturnSettlement,
  SaleReturn,
  ShiftTotals,
  TransactionPayment,
} from './cashier';
export type {
  OpnameItem,
  Purchase,
  PurchaseItem,
  PurchasePayment,
  StockLedgerEntry,
  StockOpname,
  StockSource,
  Supplier,
} from './stock';
import type { MemberPrices, PriceSource, ProductVariant, WholesaleTier } from './pricing';
import type { MoneyMethod, TransactionPayment } from './cashier';

export const productCategories = [
  'Pakaian',
  'Elektronik',
  'Aksesoris',
  'Perawatan Diri',
  'Kebutuhan Rumah Tangga',
  'Mainan & Hobi',
  'Buku & Alat Tulis',
  'Lainnya',
] as const;

export type ProductCategory = (typeof productCategories)[number];

export type PointEarningSettings = {
    rpPerPoint: number;
};

export type ReceiptSettings = {
    headerText: string;
    footerText: string;
    promoText: string;
    voiceGender: 'male' | 'female';
    notificationStyle: 'fakta' | 'pantun';
};

export type NotificationSettings = {
  dailySummaryEnabled: boolean;
};

export type FinancialSettings = {
  taxPercentage: number;
  serviceFeePercentage: number;
};

export type Store = {
  id: string;
  name: string;
  location: string;
  businessDescription?: string;
  receiptSettings?: ReceiptSettings;
  pointEarningSettings?: PointEarningSettings;
  notificationSettings?: NotificationSettings;
  financialSettings?: FinancialSettings;
  pradanaTokenBalance: number;
  adminUids: string[];
  // Diatur superadmin dari panel /superadmin; 'inactive' memblokir
  // login seluruh pengguna toko. Kosong (data lama) = aktif.
  status?: 'active' | 'inactive';
  // Satu Firestore untuk Chika POS F&B + retail: penanda jenis toko.
  // Registrasi retail mengisi 'retail', F&B mengisi 'fnb'.
  // Kosong (toko lama) = belum terklasifikasi, jangan ditebak.
  storeType?: 'fnb' | 'retail';
  createdAt: string;
  firstTransactionDate?: string | null;
  transactionCounter?: number;
  referralCode?: string;
  catalogSlug?: string;
  catalogSubscriptionExpiry?: string;
  hasUsedCatalogTrial?: boolean;
  // Paket langganan resmi (src/lib/subscription-plans.ts)
  subscriptionPlan?: 'starter' | 'growth' | 'bisnis';
  subscriptionBilling?: 'monthly' | 'yearly' | 'trial';
  subscriptionOutlets?: number;
  subscriptionExpiry?: string;
  hasUsedTrial14?: boolean;
  usagePeriod?: string; // YYYY-MM periode kuota berjalan
  whatsappUsedThisPeriod?: number;
  aiUsedThisPeriod?: number;
  theme?: any;
  socialLinks?: any;
  logoUrl?: string;
  description?: string;
  qrisImageUrl?: string;
  // Payload QRIS statis toko untuk QR dinamis nominal pas
  // (kasir, katalog, DP pending). Gambar di atas fallback.
  qrisPayload?: string;
  qrisMerchantName?: string;
  // Tenggat ambil pending order (hari); kosong = default 3 hari.
  pendingOrderExpiryDays?: number;
  // Kebijakan shift kasir: requireShift mati (default/toko lama) =
  // transaksi jalan tanpa shift tetapi terikat bila shift terbuka;
  // menyala = uang kasir wajib shift terbuka. Diatur admin.
  shiftSettings?: { requireShift: boolean };
};

export type UserRole = 'admin' | 'cashier' | 'superadmin';

export type User = {
  id: string;
  name: string;
  role: UserRole;
  email?: string;
  whatsapp?: string;
  status: 'active' | 'inactive';
  storeId?: string; // Optional: Cashiers are tied to one store
};

export type Product = {
  id: string;
  name: string;
  category: ProductCategory;
  description?: string;
  stock: number;
  // Unit yang ditahan pending order aktif; tersedia = stock - reservedStock.
  reservedStock?: number;
  price: number;
  costPrice: number;
  supplierId: string;
  imageUrl: string;
  imageHint: string;
  attributes: {
    brand: string;
    barcode?: string;
    [key: string]: string | number | boolean | null | undefined;
  };
  // Varian (ukuran/warna/dll) ditanam di dokumen produk; kosong =
  // produk tanpa varian seperti data lama. Bila ada varian, stock/
  // reservedStock/price di atas adalah agregat turunan (total stok,
  // total reservasi, harga varian termurah) yang disinkronkan server.
  variants?: ProductVariant[];
  // Harga grosir/member unit jual produk tanpa varian. Untuk produk
  // bervarian, tier/harga member ada di tiap varian.
  wholesaleTiers?: WholesaleTier[];
  memberPrices?: MemberPrices;
  // Ambang peringatan stok menipis produk tanpa varian; 0/kosong =
  // tidak dipantau. Produk bervarian memakai minStock tiap varian.
  minStock?: number;
};

export type Customer = {
  id: string;
  name: string;
  phone: string;
  address: string;
  latitude?: number;
  longitude?: number;
  birthDate: string; // YYYY-MM-DD
  joinDate: string; // ISO 8601
  loyaltyPoints: number;
  memberTier: 'Bronze' | 'Silver' | 'Gold';
  avatarUrl: string;
};

export type TransactionStatus = 'Diproses' | 'Selesai' | 'Selesai Dibayar' | 'Belum Dibayar' | 'Dibatalkan';

export type Transaction = {
  id: string;
  receiptNumber: number;
  storeId: string;
  customerId: string;
  customerName: string;
  staffId: string;
  createdAt: string; // ISO 8601
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  serviceFeeAmount: number;
  totalAmount: number; // subtotal - discountAmount
  paymentMethod: 'Cash' | 'Card' | 'QRIS' | 'Transfer' | 'Belum Dibayar';
  pointsEarned: number;
  pointsRedeemed: number;
  items: TransactionItem[];
  // Pelunasan pending order: totalAmount tetap nilai penuh transaksi
  // (pendapatan/token/poin dihitung sekali dari total), DP yang sudah
  // diterima sebelumnya dan sisa yang dibayar saat pelunasan dicatat
  // terpisah agar tidak dobel hitung.
  pendingOrderId?: string;
  pendingOrderCode?: string;
  downPaymentAmount?: number;
  settlementAmount?: number;
  // Uang diterima + kembalian pembayaran tunai (pelunasan pending:
  // terhadap sisa bayar, bukan total penuh).
  cashReceived?: number;
  changeAmount?: number;
  // Shift kasir yang menerima uang transaksi ini (bila terbuka).
  shiftId?: string;
  staffName?: string;
  // Piutang pelanggan (paymentMethod 'Belum Dibayar'): pembayaran
  // sebagian tercatat; lunas bila paidAmount mencapai totalAmount.
  payments?: TransactionPayment[];
  paidAmount?: number;
  // Ringkasan retur per item (dokumen lengkap di koleksi returns).
  returnedAmount?: number;
  returnCount?: number;
  lastReturnAt?: string;
  fullyReturned?: boolean;
  tableId?: string; // Optional table reference
  status: TransactionStatus;
  generatedFollowUpText?: string;
};

export type TransactionItem = {
    productId: string;
    // productName sudah termasuk nama varian ("Produk — Varian")
    // agar struk/daftar lama tetap terbaca; variantId/variantName
    // adalah identitas unit jualnya untuk stok/reservasi.
    productName: string;
    variantId?: string;
    variantName?: string;
    sku?: string;
    quantity: number;
    // Harga satuan yang dipakai (grosir/member/normal/snapshot).
    price: number;
    // Harga normal sebelum grosir/member, untuk coret di struk.
    normalPrice?: number;
    priceSource?: PriceSource;
    notes?: string;
}

export type CartItem = TransactionItem;

export type OrderPayload = {
    storeId: string;
    customer: Customer;
    cart: CartItem[];
    subtotal: number;
    taxAmount: number;
    serviceFeeAmount: number;
    totalAmount: number;
    deliveryMethod: 'Ambil Sendiri' | 'Dikirim Toko';
    paymentMethod: 'Bayar di Kasir' | 'QRIS';
    notes?: string;
};

export type PendingOrderStatus =
  | 'Baru'
  | 'Disiapkan'
  | 'Siap Diambil'
  | 'Siap Dikirim'
  | 'Selesai'
  | 'Batal'
  | 'Kedaluwarsa';

export type PendingStatusHistoryEntry = {
  status: PendingOrderStatus;
  at: string; // ISO 8601
  byUid?: string;
  byName?: string;
  note?: string;
};

export type PendingDownPayment = {
  amount: number;
  method: 'Cash' | 'Card' | 'QRIS' | 'Transfer';
  at: string; // ISO 8601
  byUid: string;
  byName: string;
  shiftId?: string;
  cashReceived?: number;
  changeAmount?: number;
};

export type PendingOrder = {
  id: string;
  storeId: string;
  customer: Customer;
  items: CartItem[];
  subtotal: number;
  taxAmount: number;
  serviceFeeAmount: number;
  totalAmount: number;
  deliveryMethod: 'Ambil Sendiri' | 'Dikirim Toko';
  paymentMethod: 'Bayar di Kasir' | 'QRIS';
  notes?: string;
  status: PendingOrderStatus;
  createdAt: string; // ISO 8601
  // Sprint pending order matang. Semua opsional agar pending lama
  // (status 'Baru' tanpa field ini) tetap terbaca.
  source?: 'katalog' | 'kasir';
  orderCode?: string;
  // Hash token status pelanggan; token aslinya hanya dipegang pelanggan.
  statusTokenHash?: string;
  expiresAt?: string; // ISO 8601 tenggat ambil
  statusHistory?: PendingStatusHistoryEntry[];
  cancelReason?: string;
  downPayments?: PendingDownPayment[];
  paidAmount?: number;
  stockReserved?: boolean;
  claimedBy?: string;
  claimedByName?: string;
  claimedAt?: string;
  completedTransactionId?: string;
  createdByUid?: string;
  createdByName?: string;
  updatedAt?: string;
};

export type RedemptionOption = {
  id: string;
  description: string;
  pointsRequired: number;
  value: number;
  isActive: boolean;
};

export type Challenge = {
  tier: string;
  description: string;
  target: number;
  reward: string;
};

export type ChallengePeriod = {
  id: string;
  startDate: string;
  endDate: string;
  period: string;
  challenges: Challenge[];
  isActive: boolean;
  createdAt: string;
};

export type TopUpRequest = {
  id: string;
  storeId: string;
  storeName: string;
  userId: string;
  userName: string;
  amount: number;
  tokensToAdd: number;
  uniqueCode: number;
  totalAmount: number;
  // QRIS dibuat sebelum bayar (verifikasi mutasi GoPay), bukti
  // hanya wajib untuk transfer bank manual.
  proofUrl?: string | null;
  paymentMethod?: 'qris' | 'bank-transfer';
  status: 'pending' | 'disetujui' | 'ditolak';
  requestedAt: string; // ISO 8601 string
  processedAt?: string; // ISO 8601 string
  processedBy?: string;
  autoVerifiedMutationId?: string;
};

export type TransactionFeeSettings = {
  tokenValueRp: number;
  feePercentage: number;
  minFeeRp: number;
  maxFeeRp: number;
  aiUsageFee: number;
  newStoreBonusTokens: number;
  aiBusinessPlanFee: number;
  aiSessionFee: number;
  aiSessionDurationMinutes: number;
  catalogTrialFee: number;
  catalogTrialDurationMonths: number;
  catalogMonthlyFee: number;
  catalogSixMonthFee: number;
  catalogYearlyFee: number;
  taxPercentage: number;
  serviceFeePercentage: number;
};

export type AppliedStrategy = {
  id: string;
  type: 'weekly' | 'monthly';
  recommendation: string;
  appliedDate: string;
  status: 'active' | 'completed';
};

export type AdminRecommendationOutput = {
  weeklyRecommendation: string;
  monthlyRecommendation: string;
};

export type WhatsappSettings = {
  deviceId: string;
  adminGroup: string;
};

// Types for Catalog AI Assistant
export type ProductInfo = {
    name: string;
    description?: string;
    price: number;
};

export type CatalogAssistantInput = {
  userQuestion: string;
  productContext: ProductInfo;
  storeName: string;
};
export type CatalogAssistantOutput = {
  answer: string;
};

export const defaultFeeSettings: TransactionFeeSettings = {
  tokenValueRp: 1000,
  feePercentage: 0.005,
  minFeeRp: 500,
  maxFeeRp: 2500,
  aiUsageFee: 1,
  newStoreBonusTokens: 50,
  aiBusinessPlanFee: 25,
  aiSessionFee: 5,
  aiSessionDurationMinutes: 30,
  catalogTrialFee: 0,
  catalogTrialDurationMonths: 1,
  catalogMonthlyFee: 150,
  catalogSixMonthFee: 800,
  catalogYearlyFee: 1500,
  taxPercentage: 0,
  serviceFeePercentage: 0,
};

export type BankAccountSettings = {
    bankName: string;
    accountNumber: string;
    accountHolder: string;
};

export const defaultBankAccountSettings: BankAccountSettings = {
    // Diatur superadmin di appSettings/bankAccount; jangan hardcode
    // nomor rekening asli di kode (repo publik).
    bankName: '',
    accountNumber: '',
    accountHolder: '',
};

// Default settings if the document doesn't exist in Firestore.
export const defaultWhatsappSettings: WhatsappSettings = {
    // Device ID hanya dari env WHATSAPP_DEVICE_ID di server;
    // jangan hardcode di kode (repo publik).
    deviceId: '',
    adminGroup: '',
};
