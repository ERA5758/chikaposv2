import {
  MIRA_CHAT_BUTTON_WEBM_BASE64,
  miraChatButtonAssetResponse,
} from '@/lib/mira-chat-button-assets';

// Video Mira tombol Chat AI. Lihat mira-chat-button-assets.ts kenapa aset
// disajikan route handler, bukan file public/.
export function GET() {
  return miraChatButtonAssetResponse(MIRA_CHAT_BUTTON_WEBM_BASE64, 'video/webm');
}
