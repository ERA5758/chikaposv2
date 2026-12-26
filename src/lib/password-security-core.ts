// Inti Keamanan/Password Chika POS — fungsi murni, aman diimpor
// klien, diuji di scripts/test-password-security.mjs
// (26 Des 2026, keputusan pengguna: tambah password untuk akun
// Google + ubah password untuk akun email di semua aplikasi
// ekosistem; F&B dan Retail berbagi project Firebase yang sama,
// jadi akunnya sama dan UI-nya sama di kedua aplikasi).
//
// Password hanya pernah dikirim ke Firebase Auth (linkWithCredential
// / updatePassword / reauthenticate) — tidak dicatat, tidak dikirim
// ke server sendiri, tidak masuk log.

export const MIN_PASSWORD_LENGTH = 8;

export interface SignInMethods {
  hasGoogle: boolean;
  hasPassword: boolean;
  /** Provider lain di luar Google dan email+password. */
  otherProviderIds: string[];
  /** Label bahasa manusia untuk ditampilkan di Pengaturan. */
  label: string;
}

export function getSignInMethods(
  providerIds: readonly string[],
): SignInMethods {
  const ids = [...new Set(providerIds.filter(Boolean))];
  const hasGoogle = ids.includes('google.com');
  const hasPassword = ids.includes('password');
  const otherProviderIds = ids.filter(
    (id) => id !== 'google.com' && id !== 'password',
  );
  let label: string;
  if (hasGoogle && hasPassword) label = 'Google dan Email + password';
  else if (hasGoogle) label = 'Google (belum ada password)';
  else if (hasPassword) label = 'Email + password';
  else if (otherProviderIds.length > 0) label = 'Metode masuk lain';
  else label = 'Belum terdeteksi';
  return { hasGoogle, hasPassword, otherProviderIds, label };
}

/**
 * Validasi password baru. Mengembalikan pesan galat bahasa manusia,
 * atau null bila lolos. `currentPassword` hanya diisi pada alur ubah
 * password dengan verifikasi password lama.
 */
export function validateNewPassword(
  newPassword: string,
  confirmPassword: string,
  currentPassword?: string,
): string | null {
  if (!newPassword) return 'Password baru harus diisi.';
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return `Password baru harus minimal ${MIN_PASSWORD_LENGTH} karakter.`;
  }
  if (!confirmPassword) return 'Konfirmasi password baru harus diisi.';
  if (newPassword !== confirmPassword) {
    return 'Konfirmasi password tidak sama dengan password baru.';
  }
  if (currentPassword && newPassword === currentPassword) {
    return 'Password baru tidak boleh sama dengan password saat ini.';
  }
  return null;
}

/** Pesan galat Firebase Auth dalam bahasa manusia (Indonesia). */
export function passwordSecurityErrorMessage(code: string): string {
  switch (code) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
      return 'Password saat ini salah. Periksa lagi, lalu coba kembali.';
    case 'auth/weak-password':
      return `Password terlalu lemah. Gunakan minimal ${MIN_PASSWORD_LENGTH} karakter, campur huruf dan angka agar lebih kuat.`;
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Verifikasi Google dibatalkan. Tidak ada perubahan yang disimpan.';
    case 'auth/popup-blocked':
      return 'Popup verifikasi Google diblokir browser. Izinkan popup untuk situs ini, lalu coba lagi.';
    case 'auth/user-mismatch':
      return 'Akun Google yang dipilih berbeda dengan akun yang sedang login. Pilih akun Google yang sama dengan email Anda.';
    case 'auth/credential-already-in-use':
    case 'auth/email-already-in-use':
      return 'Email ini sudah terhubung ke akun lain, jadi password tidak bisa ditambahkan di sini. Hubungi dukungan bila ini email Anda.';
    case 'auth/provider-already-linked':
      return 'Akun Anda ternyata sudah punya password. Muat ulang halaman ini, lalu gunakan Ubah Password.';
    case 'auth/requires-recent-login':
      return 'Demi keamanan, verifikasi ulang diperlukan. Coba lagi dan selesaikan verifikasi saat diminta.';
    case 'auth/too-many-requests':
      return 'Terlalu banyak percobaan. Tunggu beberapa menit, lalu coba lagi.';
    case 'auth/network-request-failed':
      return 'Koneksi internet bermasalah. Periksa jaringan Anda, lalu coba lagi.';
    case 'auth/operation-not-allowed':
      return 'Login email + password belum diaktifkan untuk aplikasi ini. Hubungi dukungan.';
    case 'auth/invalid-email':
      return 'Alamat email akun Anda tidak valid, jadi password tidak bisa ditambahkan.';
    case 'auth/user-not-found':
    case 'auth/user-disabled':
      return 'Akun tidak ditemukan atau sedang dinonaktifkan. Silakan login ulang atau hubungi dukungan.';
    default:
      return 'Terjadi kesalahan. Tidak ada perubahan yang disimpan, silakan coba lagi.';
  }
}
