'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/auth-context';
import { BusinessAnalystChatDialog } from './business-analyst-chat-dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

export function ChikaChatButton() {
  const { currentUser } = useAuth();
  const [isDialogOpen, setIsDialogOpen] = React.useState(false);

  // This button is only for admins.
  if (currentUser?.role !== 'admin') {
    return null;
  }

  return (
    <>
      <div className="fixed bottom-40 right-4 z-40 non-printable lg:bottom-16" data-tour="chika-chat-button">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="relative block h-14 w-14">
              <span aria-hidden="true" className="mira-chat-ring absolute inset-0 rounded-full bg-violet-500/50" />
              <Button
                size="lg"
                aria-label="Chat AI"
                className="relative h-14 w-14 overflow-hidden rounded-full p-0 shadow-lg ring-2 ring-violet-400/80 hover:ring-violet-300"
                onClick={() => setIsDialogOpen(true)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/mira-chat.svg" alt="" width={56} height={56} className="mira-chat-img h-full w-full scale-110 object-cover" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="left">
            <p>Tanya Mira AI</p>
          </TooltipContent>
        </Tooltip>
      </div>
      <BusinessAnalystChatDialog open={isDialogOpen} onOpenChange={setIsDialogOpen} />
    </>
  );
}
