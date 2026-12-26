// Uji Keamanan/Password Chika POS (26 Des 2026): deteksi metode
// masuk dari provider Firebase, validasi password baru (min 8,
// konfirmasi cocok, tidak sama dengan yang lama), pesan galat
// bahasa manusia, dan audit statis kartu Pengaturan (tambah
// password akun Google via reauth + linkWithCredential, ubah
// password via reauth + updatePassword, pilihan verifikasi untuk
// akun Google+password, tampil/sembunyi, anti klik dobel, pas HP,
// password tidak dicatat/dikirim ke server sendiri, nama internal
// tidak tampil, UI lama tidak dobel).
// Tanpa akun sungguhan/Firebase/jaringan; tidak mengubah password
// siapa pun. Jalankan: npm run test:password-security
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MIN_PASSWORD_LENGTH,
  getSignInMethods,
  passwordSecurityErrorMessage,
  validateNewPassword,
} from '../src/lib/password-security-core.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

check('metode masuk: Google saja', () => {
  const m = getSignInMethods(['google.com']);
  assert.equal(m.hasGoogle, true);
  assert.equal(m.hasPassword, false);
  assert.match(m.label, /Google/);
  assert.match(m.label, /belum ada password/);
});

check('metode masuk: email+password saja', () => {
  const m = getSignInMethods(['password']);
  assert.equal(m.hasGoogle, false);
  assert.equal(m.hasPassword, true);
  assert.equal(m.label, 'Email + password');
});

check('metode masuk: Google dan password', () => {
  const m = getSignInMethods(['password', 'google.com', 'google.com']);
  assert.equal(m.hasGoogle, true);
  assert.equal(m.hasPassword, true);
  assert.equal(m.label, 'Google dan Email + password');
});

check('metode masuk: provider lain / kosong', () => {
  assert.equal(getSignInMethods(['phone']).label, 'Metode masuk lain');
  assert.deepEqual(getSignInMethods(['phone']).otherProviderIds, ['phone']);
  assert.equal(getSignInMethods([]).label, 'Belum terdeteksi');
});

check('validasi: minimal 8 karakter', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.match(validateNewPassword('abc123', 'abc123'), /minimal 8/);
  assert.equal(validateNewPassword('abc12345', 'abc12345'), null);
});

check('validasi: kosong dan konfirmasi tidak cocok', () => {
  assert.match(validateNewPassword('', ''), /harus diisi/);
  assert.match(validateNewPassword('abc12345', ''), /Konfirmasi/);
  assert.match(validateNewPassword('abc12345', 'abc12346'), /tidak sama/);
});

check('validasi: password baru tidak boleh sama dengan lama', () => {
  assert.match(
    validateNewPassword('abc12345', 'abc12345', 'abc12345'),
    /tidak boleh sama/,
  );
  assert.equal(validateNewPassword('abc12345', 'abc12345', 'lama12345'), null);
});

check('galat bahasa manusia, bukan kode mentah', () => {
  for (const code of [
    'auth/wrong-password',
    'auth/invalid-credential',
    'auth/weak-password',
    'auth/popup-closed-by-user',
    'auth/popup-blocked',
    'auth/user-mismatch',
    'auth/credential-already-in-use',
    'auth/provider-already-linked',
    'auth/requires-recent-login',
    'auth/too-many-requests',
    'auth/network-request-failed',
    'auth/operation-not-allowed',
    'auth/tidak-dikenal',
    '',
  ]) {
    const msg = passwordSecurityErrorMessage(code);
    assert.ok(msg.length > 10, code);
    assert.doesNotMatch(msg, /auth\//, code);
  }
  assert.match(passwordSecurityErrorMessage('auth/wrong-password'), /salah/);
  assert.match(
    passwordSecurityErrorMessage('auth/popup-closed-by-user'),
    /dibatalkan/,
  );
});

const card = readFileSync(
  new URL('../src/components/dashboard/password-security-card.tsx', import.meta.url),
  'utf8',
);
const settings = readFileSync(
  new URL('../src/app/dashboard/views/settings.tsx', import.meta.url),
  'utf8',
);

check('kartu: metode masuk dari providerData', () => {
  assert.match(card, /providerData/);
  assert.match(card, /getSignInMethods/);
  assert.match(card, /Metode masuk saat ini/);
});

check('kartu: tambah password Google = reauth popup + linkWithCredential', () => {
  assert.match(card, /reauthenticateWithPopup/);
  assert.match(card, /GoogleAuthProvider/);
  assert.match(card, /linkWithCredential/);
  assert.match(card, /EmailAuthProvider\.credential\(\s*current\.email/);
  assert.match(card, /Tambah Password/);
});

check('kartu: ubah password = reauth + updatePassword, tanpa logout paksa', () => {
  assert.match(card, /reauthenticateWithCredential/);
  assert.match(card, /updatePassword\(current, newPassword\)/);
  assert.doesNotMatch(card, /signOut/);
});

check('kartu: Google+password boleh verifikasi salah satu', () => {
  assert.match(card, /reauthMethod/);
  assert.match(card, /Password saat ini/);
  assert.match(card, /Akun Google/);
});

check('kartu: tampil/sembunyi, loading, anti klik dobel, pas HP', () => {
  assert.match(card, /EyeOff/);
  assert.match(card, /animate-spin/);
  assert.match(card, /busyRef/);
  assert.match(card, /max-w-md/);
  assert.match(card, /break-all/);
  assert.match(card, /autoComplete/);
});

check('kartu: password tidak dicatat/dikirim ke server sendiri', () => {
  assert.doesNotMatch(card, /console\./);
  assert.doesNotMatch(card, /fetch\(/);
  assert.doesNotMatch(card, /localStorage|sessionStorage/);
});

check('pengaturan: kartu baru terpasang, form lama tidak dobel', () => {
  assert.match(settings, /PasswordSecurityCard/);
  assert.doesNotMatch(settings, /handlePasswordChange/);
  assert.doesNotMatch(settings, /PasswordFormSchema/);
});

check('nama internal tidak tampil di permukaan baru', () => {
  assert.doesNotMatch(card, /MiraPay|MiraWA/);
});

console.log(`\n${passed} pemeriksaan lolos.`);
