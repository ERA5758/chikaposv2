#!/usr/bin/env node
// Menjadikan satu akun Firebase Auth sebagai superadmin Chika POS (satu panel F&B + retail, Firestore bersama):
// menyetel custom claim role=superadmin dan dokumen users/{uid}.
//
// Pakai (dari folder repo, kredensial Admin SDK lewat environment):
//   FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
//     node scripts/set-superadmin.mjs email@contoh.com "Nama Superadmin"
//
// Akunnya harus sudah terdaftar di Firebase Auth (mis. lewat halaman
// register, lalu naikkan perannya dengan script ini). Setelah itu
// pengguna wajib logout/login lagi agar custom claim terbaca.
import admin from 'firebase-admin';

const [email, name] = process.argv.slice(2);
if (!email) {
  console.error('Pakai: node scripts/set-superadmin.mjs <email> [nama]');
  process.exit(1);
}
for (const key of ['FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY']) {
  if (!process.env[key]) {
    console.error(`Environment variable ${key} belum terpasang.`);
    process.exit(1);
  }
}

admin.initializeApp({
  credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
  }),
});

const user = await admin.auth().getUserByEmail(email);
await admin.auth().setCustomUserClaims(user.uid, { role: 'superadmin' });
await admin.firestore().collection('users').doc(user.uid).set(
  {
    name: name || user.displayName || 'Superadmin',
    email,
    role: 'superadmin',
    status: 'active',
  },
  { merge: true },
);

console.log(`Superadmin aktif: ${email} (${user.uid})`);
console.log('Minta pengguna logout lalu login lagi, kemudian buka /superadmin.');
