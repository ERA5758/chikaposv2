'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/auth-context';
import { BusinessAnalystChatDialog } from './business-analyst-chat-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import {
  MIRA_CHAT_BUTTON_SIZE,
  clampMiraChatButtonPosition,
  isMiraChatButtonDrag,
  miraChatButtonDefaultPosition,
  parseMiraChatButtonPosition,
  serializeMiraChatButtonPosition,
  snapMiraChatButtonPosition,
  type MiraChatButtonPosition,
} from '@/lib/mira-chat-button-core';

// Posisi tombol tersimpan per aplikasi, jadi geseran di aplikasi ini tidak
// mengubah posisi tombol di aplikasi lain.
const POSITION_STORAGE_KEY = 'mira-chat-button-pos:chika-retail';

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  origin: MiraChatButtonPosition;
  moved: boolean;
}

export function ChikaChatButton() {
  const { currentUser } = useAuth();
  const [isDialogOpen, setIsDialogOpen] = React.useState(false);
  const [position, setPosition] = React.useState<MiraChatButtonPosition | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [tooltipOpen, setTooltipOpen] = React.useState(false);
  const [reducedMotion, setReducedMotion] = React.useState(false);
  const [videoFailed, setVideoFailed] = React.useState(false);
  const dragRef = React.useRef<DragState | null>(null);
  const suppressClickRef = React.useRef(false);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);

  // Posisi awal: posisi tersimpan bila ada, selain itu kanan bawah seperti
  // posisi tetap lama. Posisi di luar layar (mis. sesudah rotasi atau ganti
  // ukuran jendela) dikoreksi clamp.
  React.useEffect(() => {
    let stored: MiraChatButtonPosition | null = null;
    try {
      stored = parseMiraChatButtonPosition(window.localStorage.getItem(POSITION_STORAGE_KEY));
    } catch {
      stored = null;
    }
    setPosition(
      stored
        ? clampMiraChatButtonPosition(stored, window.innerWidth, window.innerHeight)
        : miraChatButtonDefaultPosition(window.innerWidth, window.innerHeight),
    );
    const onResize = () => {
      setPosition((current) =>
        current
          ? clampMiraChatButtonPosition(current, window.innerWidth, window.innerHeight)
          : current,
      );
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  React.useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(media.matches);
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  // React tidak selalu menulis atribut muted, jadi pastikan langsung di
  // elemen agar autoplay video tanpa suara diizinkan browser.
  React.useEffect(() => {
    if (videoRef.current) videoRef.current.muted = true;
  }, [reducedMotion, videoFailed]);

  const savePosition = React.useCallback((next: MiraChatButtonPosition) => {
    try {
      window.localStorage.setItem(POSITION_STORAGE_KEY, serializeMiraChatButtonPosition(next));
    } catch {
      // Penyimpanan gagal (mode privat/penuh): tombol tetap bisa digeser,
      // hanya posisinya tidak diingat.
    }
  }, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const origin =
      position ?? miraChatButtonDefaultPosition(window.innerWidth, window.innerHeight);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && !isMiraChatButtonDrag(deltaX, deltaY)) return;
    if (!drag.moved) {
      drag.moved = true;
      setIsDragging(true);
      setTooltipOpen(false);
    }
    setPosition(
      clampMiraChatButtonPosition(
        { x: drag.origin.x + deltaX, y: drag.origin.y + deltaY },
        window.innerWidth,
        window.innerHeight,
      ),
    );
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) return;
    // Geser bukan klik: klik sesudah pointerup tidak boleh membuka chat.
    suppressClickRef.current = true;
    setIsDragging(false);
    setPosition((current) => {
      const snapped = snapMiraChatButtonPosition(
        current ?? drag.origin,
        window.innerWidth,
        window.innerHeight,
      );
      savePosition(snapped);
      return snapped;
    });
  };

  const onClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setIsDialogOpen(true);
  };

  // This button is only for admins.
  if (currentUser?.role !== 'admin') {
    return null;
  }

  const showVideo = !reducedMotion && !videoFailed;

  return (
    <>
      <div
        data-tour="chika-chat-button"
        className={
          position
            ? 'fixed z-40 touch-none select-none non-printable ' +
              (isDragging ? 'cursor-grabbing' : 'cursor-grab transition-[left,top] duration-200 ease-out')
            : 'fixed bottom-40 right-4 z-40 touch-none select-none non-printable lg:bottom-16'
        }
        style={
          position
            ? { left: position.x, top: position.y, width: MIRA_CHAT_BUTTON_SIZE, height: MIRA_CHAT_BUTTON_SIZE }
            : undefined
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onContextMenu={(event) => event.preventDefault()}
      >
        <Tooltip
          open={tooltipOpen && !isDragging}
          onOpenChange={(open) => {
            if (!isDragging) setTooltipOpen(open);
          }}
        >
          <TooltipTrigger asChild>
            <span className="relative block h-[60px] w-[60px]">
              <span aria-hidden="true" className="mira-chat-ring absolute inset-0 rounded-full bg-violet-500/50" />
              <Button
                size="lg"
                aria-label="Chat AI"
                className="relative h-[60px] w-[60px] overflow-hidden rounded-full p-0 shadow-lg ring-2 ring-violet-400/80 hover:ring-violet-300"
                onClick={onClick}
              >
                {showVideo ? (
                  <video
                    ref={videoRef}
                    className="pointer-events-none h-full w-full object-cover"
                    autoPlay
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    poster="/mira-chat-button-poster.jpg"
                    aria-hidden="true"
                    draggable={false}
                    onError={() => setVideoFailed(true)}
                  >
                    <source src="/mira-chat-button.webm" type="video/webm" />
                    <source src="/mira-chat-button.mp4" type="video/mp4" />
                  </video>
                ) : (
                  // Poster diam untuk prefers-reduced-motion / video gagal.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src="/mira-chat-button-poster.jpg"
                    alt=""
                    width={60}
                    height={60}
                    draggable={false}
                    className="pointer-events-none h-full w-full object-cover"
                  />
                )}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side={position && position.x < 120 ? 'right' : 'left'}>
            <p>Tanya Mira AI (bisa digeser)</p>
          </TooltipContent>
        </Tooltip>
      </div>
      <BusinessAnalystChatDialog open={isDialogOpen} onOpenChange={setIsDialogOpen} />
    </>
  );
}
