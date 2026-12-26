'use server';

import { resolveWhatsappGatewayBaseUrl } from './whatsapp-gateway';

/**
 * Gateway nomor pusat platform — HANYA untuk pengecualian yang
 * penerimanya bukan tenant/pelanggan toko: grup admin platform
 * dan selamat datang owner yang baru mendaftar (belum punya
 * nomor toko terhubung). Notifikasi berkaitan toko/pelanggan
 * wajib lewat sendStoreWhatsapp (nomor toko via MiraHub).
 *
 * Sends a WhatsApp message via the internal WhatsApp gateway
 * (WHATSAPP_GATEWAY_URL may override the default). Format:
 * device_id + number/group + message.
 * It reads the device ID from environment variables.
 * This function is intended for server-side use only.
 *
 * @param message The message to send.
 * @param target The recipient's number or group name. Defaults to admin group from env.
 * @param isGroup Whether the target is a group.
 */
export async function internalSendWhatsapp(message: string, target?: string, isGroup: boolean = false) {
    const deviceId = process.env.WHATSAPP_DEVICE_ID;
    const adminGroup = process.env.WHATSAPP_ADMIN_GROUP;

    if (!deviceId) {
        console.error('WhatsApp Device ID is not configured in environment variables (WHATSAPP_DEVICE_ID).');
        throw new Error('Konfigurasi WhatsApp di server belum lengkap.');
    }
    
    const finalTarget = target || adminGroup;

    if (!finalTarget) {
        console.error('WhatsApp target number or group is missing and no default admin group is set.');
        throw new Error('Target pengiriman WhatsApp tidak ditemukan.');
    }

    const formData = new FormData();
    formData.append('device_id', deviceId);
    formData.append(isGroup ? 'group' : 'number', finalTarget);
    formData.append('message', message);
    
    const endpoint = isGroup ? 'sendGroup' : 'send';
    // Melempar galat jelas bila WHATSAPP_GATEWAY_URL tidak valid/https,
    // sebelum apa pun terkirim.
    const webhookUrl = `${resolveWhatsappGatewayBaseUrl()}/api/${endpoint}`;

    try {
        const response = await fetch(webhookUrl, {
            method: 'POST',
            body: formData,
        });

        // Body bisa bukan JSON (mis. halaman galat proxy); jangan crash.
        const responseJson = await response.json().catch(() => null) as
            | { status?: string; reason?: string }
            | null;

        if (!response.ok || responseJson?.status === 'error') {
            console.error('WhatsApp gateway API Error:', {
                status: response.status,
                reason: responseJson?.reason || 'Unknown error from WhatsApp gateway'
            });
            throw new Error(responseJson?.reason || `Gagal mengirim pesan ke ${finalTarget}.`);
        }
        
        console.log(`WhatsApp message sent successfully to ${finalTarget}.`);

    } catch (error) {
        console.error("Failed to send WhatsApp message via internal function:", error);
        throw error; // Re-throw to be handled by the caller
    }
}
