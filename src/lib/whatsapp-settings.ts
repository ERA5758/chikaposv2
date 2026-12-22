import { adminDb } from './firebase-admin';

export type WhatsappSettings = {
    deviceId: string;
    adminGroup: string; // The group name or ID for admin notifications
};

// Device ID WhatsApp HANYA dari env server WHATSAPP_DEVICE_ID.
// Jangan pernah hardcode nilainya di kode (repo publik) dan jangan
// menyimpannya kembali ke Firestore dari sini.
export const defaultWhatsappSettings: WhatsappSettings = {
    deviceId: '',
    adminGroup: '',
};

/**
 * Fetches WhatsApp settings server-side. Device ID selalu dari env;
 * adminGroup boleh dari appSettings/whatsappConfig atau env
 * WHATSAPP_ADMIN_GROUP.
 */
export async function getWhatsappSettings(_storeId?: string): Promise<WhatsappSettings> {
    const deviceId = process.env.WHATSAPP_DEVICE_ID || '';
    let adminGroup = process.env.WHATSAPP_ADMIN_GROUP || '';
    try {
        const docSnap = await adminDb.collection('appSettings').doc('whatsappConfig').get();
        if (docSnap.exists) {
            const data = docSnap.data() as Partial<WhatsappSettings>;
            if (!adminGroup && typeof data.adminGroup === 'string') {
                adminGroup = data.adminGroup;
            }
        }
    } catch (error) {
        console.error("Error fetching WhatsApp settings:", error);
    }
    return { deviceId, adminGroup };
}
