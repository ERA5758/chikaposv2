import { redirect } from 'next/navigation';

// Halaman minimal QRIS superadmin sudah dilebur ke panel penuh
// /superadmin (QRIS platform + sesi GoPay di tab Pengaturan,
// verifikasi top-up di tab Top-Up). Route lama dipertahankan
// sebagai redirect agar tautan/bookmark lama tidak putus.
export default function SuperadminQrisRedirectPage() {
  redirect('/superadmin');
}
