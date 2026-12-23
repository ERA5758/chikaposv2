// Kunci publik VAPID Web Push Chika POS Retail (aman dipublikasikan; pasangan
// private-nya HANYA ada di env server VAPID_PRIVATE_KEY).
// PUSH_APP_ID membedakan subscription antar aplikasi karena Firebase
// project dipakai bersama: subscription retail tidak boleh dikirimi
// server F&B (kunci VAPID berbeda) dan sebaliknya.
export const VAPID_PUBLIC_KEY =
  'BLbkVlimMoxdTCFm6xoKksiRneZFK60Ep-n4BSKYu-Svk1VZeJfo4KCwzsg8sblmjzqCZF-3GEMydPP_SwrGe-8';
export const PUSH_APP_ID = 'retail';
export const VAPID_SUBJECT = 'https://chikapos.vercel.app';
