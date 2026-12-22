import { NextResponse } from 'next/server';

// Device ID WhatsApp adalah rahasia server (env WHATSAPP_DEVICE_ID)
// dan tidak pernah dikembalikan ke klien. Endpoint ini hanya
// melaporkan apakah WhatsApp platform sudah terkonfigurasi.
export async function GET() {
  return NextResponse.json({
    configured: Boolean(process.env.WHATSAPP_DEVICE_ID),
  });
}
