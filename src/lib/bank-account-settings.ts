
'use client';

import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';

export type BankAccountSettings = {
    bankName: string;
    accountNumber: string;
    accountHolder: string;
};

// Default settings if the document doesn't exist in Firestore.
export const defaultBankAccountSettings: BankAccountSettings = {
    // Diatur superadmin di appSettings/bankAccount; jangan hardcode
    // nomor rekening asli di kode (repo publik).
    bankName: '',
    accountNumber: '',
    accountHolder: '',
};

/**
 * Fetches Bank Account settings from Firestore.
 * @returns The bank account settings, or default settings if not found.
 */
export async function getBankAccountSettings(): Promise<BankAccountSettings> {
    const settingsDocRef = doc(db, 'appSettings', 'bankAccount');
    try {
        const docSnap = await getDoc(settingsDocRef);

        if (docSnap.exists()) {
            return { ...defaultBankAccountSettings, ...docSnap.data() };
        } else {
            // Belum diatur superadmin. Jangan menulis default dari
            // klien: rules hanya mengizinkan superadmin mengubah
            // appSettings.
            console.warn(`Bank account settings not found in appSettings/bankAccount.`);
            return defaultBankAccountSettings;
        }
    } catch (error) {
        console.error("Error fetching bank account settings:", error);
        return defaultBankAccountSettings;
    }
}
