'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  CircleDollarSign,
  LogOut,
  Moon,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { useAuth } from '@/contexts/auth-context';
import { MENU_GROUPS } from '@/components/dashboard/menu-groups';
import { Dialog } from '@/components/ui/dialog';
import { TopUpDialog } from '@/components/dashboard/top-up-dialog';
import { cn } from '@/lib/utils';

// Dock menu bawah khusus HP/tablet kecil: tombol per kategori,
// ketuk kategori untuk membuka daftar menunya di atas dock.
export function MobileDock({ pradanaTokenBalance }: { pradanaTokenBalance: number }) {
  const { currentUser, activeStore, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [openGroup, setOpenGroup] = React.useState<string | null>(null);
  const [isTopUpOpen, setIsTopUpOpen] = React.useState(false);

  const defaultView = currentUser?.role === 'admin' ? 'overview' : 'pos';
  const currentView = searchParams.get('view') || defaultView;

  if (!currentUser) return null;

  // Kategori Pengaturan selalu tampil walau itemnya khusus admin,
  // karena panelnya juga memuat Pengaturan/Tema/Keluar untuk kasir.
  const groups = MENU_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) =>
      (item.roles as string[]).includes(currentUser.role),
    ),
  })).filter((group) => group.items.length > 0 || group.group === 'Pengaturan Toko');

  const navigate = (view: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('view', view);
    setOpenGroup(null);
    router.push(`${pathname}?${params.toString()}`);
  };

  const activeGroup =
    currentView === 'settings'
      ? groups.find((group) => group.group === 'Pengaturan Toko')
      : groups.find((group) => group.items.some((item) => item.view === currentView));
  const sheetGroup = groups.find((group) => group.group === openGroup);

  return (
    <>
      {sheetGroup && (
        <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setOpenGroup(null)}>
          <div
            className="absolute inset-x-3 bottom-24 max-h-[70svh] overflow-y-auto rounded-2xl border bg-background p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="min-w-0">
                <p className="font-headline text-lg tracking-wide">{sheetGroup.group}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {activeStore?.name} · {currentUser.name} ({currentUser.role})
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup menu"
                className="shrink-0 rounded-full p-2 hover:bg-muted"
                onClick={() => setOpenGroup(null)}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {sheetGroup.items.map((item) => (
                <button
                  key={item.view}
                  type="button"
                  onClick={() => navigate(item.view)}
                  className={cn(
                    'flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-center text-xs font-medium',
                    currentView === item.view
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'hover:bg-muted',
                  )}
                >
                  <item.icon className="h-6 w-6" />
                  {item.label}
                </button>
              ))}
              {sheetGroup.group === 'Pengaturan Toko' && (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('settings')}
                    className={cn(
                      'flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-center text-xs font-medium',
                      currentView === 'settings' ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted',
                    )}
                  >
                    <Settings className="h-6 w-6" />
                    Pengaturan
                  </button>
                  {currentUser.role === 'admin' && (
                    <button
                      type="button"
                      onClick={() => { setOpenGroup(null); setIsTopUpOpen(true); }}
                      className="flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-center text-xs font-medium hover:bg-muted"
                    >
                      <CircleDollarSign className="h-6 w-6" />
                      Top-Up Token
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {pradanaTokenBalance.toLocaleString('id-ID', { maximumFractionDigits: 2 })}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                    className="flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-center text-xs font-medium hover:bg-muted"
                  >
                    {theme === 'dark' ? <Sun className="h-6 w-6" /> : <Moon className="h-6 w-6" />}
                    Tema {theme === 'dark' ? 'Terang' : 'Gelap'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => { await logout(); router.push('/login'); }}
                    className="flex flex-col items-center gap-2 rounded-xl border px-2 py-4 text-center text-xs font-medium text-destructive hover:bg-muted"
                  >
                    <LogOut className="h-6 w-6" />
                    Keluar
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <nav
        aria-label="Menu utama"
        className="fixed inset-x-3 bottom-3 z-50 rounded-2xl border bg-background/95 shadow-xl backdrop-blur lg:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-stretch justify-around">
          {groups.map((group) => {
            const isActive = activeGroup?.group === group.group || openGroup === group.group;
            return (
              <button
                key={group.group}
                type="button"
                onClick={() => setOpenGroup(openGroup === group.group ? null : group.group)}
                className={cn(
                  'flex min-w-0 flex-1 flex-col items-center gap-1 rounded-2xl px-1 py-2.5 text-[11px] font-medium',
                  isActive ? 'text-primary' : 'text-muted-foreground',
                )}
              >
                <span className={cn('rounded-full px-3 py-1', isActive && 'bg-primary/15')}>
                  <group.icon className="h-5 w-5" />
                </span>
                <span className="max-w-full truncate">{group.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <Dialog open={isTopUpOpen} onOpenChange={setIsTopUpOpen}>
        <TopUpDialog setDialogOpen={setIsTopUpOpen} />
      </Dialog>
    </>
  );
}
