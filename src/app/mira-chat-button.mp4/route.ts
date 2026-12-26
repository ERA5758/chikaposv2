import {
  MIRA_CHAT_BUTTON_MP4_BASE64,
  miraChatButtonAssetResponse,
} from '@/lib/mira-chat-button-assets';

// Video Mira tombol Chat AI (cadangan MP4). Lihat
// mira-chat-button-assets.ts kenapa aset disajikan route handler, bukan
// file public/.
export function GET() {
  return miraChatButtonAssetResponse(MIRA_CHAT_BUTTON_MP4_BASE64, 'video/mp4');
}
