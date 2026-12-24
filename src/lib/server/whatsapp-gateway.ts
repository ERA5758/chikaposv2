// Pemilihan base URL gateway WhatsApp (server saja).
//
// Gateway WhatsApp internal: default https://mirawa.up.railway.app.
// WHATSAPP_GATEWAY_URL boleh diisi untuk override (mis. domain
// berubah); bila kosong, default gateway internal yang dipakai.
//
// Hanya https yang diterima supaya device_id (rahasia) tidak pernah
// terkirim ke alamat sembarangan / teks polos. Env tidak valid =
// gagal dengan pesan jelas, pesan TIDAK dikirim.

export const WHATSAPP_GATEWAY_DEFAULT = 'https://mirawa.up.railway.app';

export function resolveWhatsappGatewayBaseUrl(
    raw: string | undefined = process.env.WHATSAPP_GATEWAY_URL,
): string {
    const value = (raw ?? '').trim();
    if (!value) return WHATSAPP_GATEWAY_DEFAULT;

    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new Error('WHATSAPP_GATEWAY_URL tidak valid; pesan WhatsApp tidak dikirim.');
    }
    if (url.protocol !== 'https:') {
        throw new Error('WHATSAPP_GATEWAY_URL harus https; pesan WhatsApp tidak dikirim.');
    }
    // Normalisasi trailing slash; pertahankan path prefix bila ada.
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${path}`;
}
