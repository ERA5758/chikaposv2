'use client';

import { AIHint } from './ai-hint';
import { aiFeatures } from '@/lib/ai-features';
import { PushNotificationButton } from './push-notification-button';

export function Header({
  title,
  view,
}: {
  title: string;
  view: string;
}) {

  const aiFeatureInfo = aiFeatures[view];

  return (
    <header className="sticky top-0 z-10 flex h-auto flex-col gap-4 border-b bg-background px-4 pt-4 sm:px-6">
      <div className="flex h-12 items-center justify-between">
        <div className="flex min-w-0 items-center gap-2">
          {/* Navigasi HP memakai dock bawah; sidebar desktop selalu tampil. */}
          <h1 data-tour="header-title" className="min-w-0 truncate font-headline text-xl tracking-wide text-foreground sm:text-3xl">
            {title}
          </h1>
        </div>
        <PushNotificationButton />
      </div>
      {aiFeatureInfo && (
         <div className='pb-4'>
            <AIHint 
                title={aiFeatureInfo.title}
                description={aiFeatureInfo.description}
            />
         </div>
      )}
    </header>
  );
}
