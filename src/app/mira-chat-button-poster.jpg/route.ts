import {
  MIRA_CHAT_BUTTON_POSTER_BASE64,
  miraChatButtonAssetResponse,
} from '@/lib/mira-chat-button-assets';

// Poster video Mira tombol Chat AI. Lihat mira-chat-button-assets.ts kenapa
// aset disajikan route handler, bukan file public/.
export function GET() {
  return miraChatButtonAssetResponse(MIRA_CHAT_BUTTON_POSTER_BASE64, 'image/jpeg');
}
