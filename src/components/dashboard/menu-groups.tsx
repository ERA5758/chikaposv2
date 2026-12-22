import {
  BarChart4,
  Boxes,
  BookOpenCheck,
  ClipboardList,
  Contact2,
  Gift,
  History,
  Barcode,
  Clock,
  LayoutGrid,
  Map,
  Newspaper,
  Receipt,
  Settings,
  ShoppingBasket,
  Store,
  TrendingUp,
  Trophy,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

// Satu sumber daftar menu berkategori retail, dipakai sidebar desktop
// dan dock bawah di HP. Pending order adalah alur inti retail, jadi
// selalu di Operasional.
export interface MenuItem {
  view: string;
  label: string;
  icon: LucideIcon;
  roles: Array<'admin' | 'cashier'>;
  tourId: string;
}

export interface MenuGroup {
  group: string;
  shortLabel: string;
  icon: LucideIcon;
  items: MenuItem[];
}

export const MENU_GROUPS: MenuGroup[] = [
  {
    group: 'Operasional',
    shortLabel: 'Operasional',
    icon: Store,
    items: [
      { view: 'pos', label: 'Kasir POS', icon: ShoppingBasket, roles: ['admin', 'cashier'], tourId: 'sidebar-pos' },
      { view: 'pending-orders', label: 'Pending Order', icon: ClipboardList, roles: ['admin', 'cashier'], tourId: 'sidebar-pending-orders' },
      { view: 'products', label: 'Produk', icon: BookOpenCheck, roles: ['admin', 'cashier'], tourId: 'sidebar-products' },
      { view: 'customers', label: 'Pelanggan', icon: Contact2, roles: ['admin', 'cashier'], tourId: 'sidebar-customers' },
      { view: 'inventory', label: 'Stok & Opname', icon: Boxes, roles: ['admin', 'cashier'], tourId: 'sidebar-inventory' },
      { view: 'shifts', label: 'Shift Kasir', icon: Clock, roles: ['admin', 'cashier'], tourId: 'sidebar-shifts' },
      { view: 'labels', label: 'Label Barcode', icon: Barcode, roles: ['admin', 'cashier'], tourId: 'sidebar-labels' },
    ],
  },
  {
    group: 'Manajemen',
    shortLabel: 'Manajemen',
    icon: Wallet,
    items: [
      { view: 'employees', label: 'Karyawan', icon: Users, roles: ['admin'], tourId: 'sidebar-employees' },
      { view: 'catalog', label: 'Katalog Publik', icon: Newspaper, roles: ['admin'], tourId: 'sidebar-catalog' },
      { view: 'promotions', label: 'Promosi & Loyalitas', icon: Gift, roles: ['admin'], tourId: 'sidebar-promotions' },
      { view: 'suppliers', label: 'Supplier & Pembelian', icon: Truck, roles: ['admin'], tourId: 'sidebar-suppliers' },
    ],
  },
  {
    group: 'Analisis & Pertumbuhan',
    shortLabel: 'Analisis',
    icon: TrendingUp,
    items: [
      { view: 'overview', label: 'Overview', icon: LayoutGrid, roles: ['admin', 'cashier'], tourId: 'sidebar-overview' },
      { view: 'transactions', label: 'Riwayat Transaksi', icon: History, roles: ['admin', 'cashier'], tourId: 'sidebar-transactions' },
      { view: 'customer-analytics', label: 'Analisis Pelanggan', icon: BarChart4, roles: ['admin'], tourId: 'sidebar-customer-analytics' },
      { view: 'challenges', label: 'Tantangan', icon: Trophy, roles: ['admin'], tourId: 'sidebar-challenges' },
      { view: 'ai-business-plan', label: 'AI Business Plan', icon: Map, roles: ['admin'], tourId: 'sidebar-ai-business-plan' },
    ],
  },
  {
    group: 'Pengaturan Toko',
    shortLabel: 'Pengaturan',
    icon: Settings,
    items: [
      { view: 'receipt-settings', label: 'Pengaturan Struk', icon: Receipt, roles: ['admin'], tourId: 'sidebar-receipt-settings' },
    ],
  },
];
