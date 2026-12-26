'use client';

// Kartu Keamanan/Password di Pengaturan (26 Des 2026).
// - Menampilkan metode masuk saat ini dari provider Firebase.
// - Akun Google tanpa password: verifikasi Google (reauth) dulu,
//   lalu tambah password (linkWithCredential EmailAuthProvider)
//   untuk email yang sama — sesudahnya bisa login dengan keduanya.
// - Akun email+password: ubah password dengan verifikasi password
//   lama (reauth) lalu updatePassword; perangkat ini tidak dipaksa
//   logout.
// - Akun Google+password: verifikasi boleh salah satu yang sah
//   (password lama atau Google).
// Password hanya dikirim ke Firebase Auth — tidak dicatat, tidak
// dikirim ke server sendiri, tidak masuk log.

import * as React from 'react';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  updatePassword,
  type User,
} from 'firebase/auth';
import { FirebaseError } from 'firebase/app';
import { Eye, EyeOff, KeyRound, Loader, ShieldCheck } from 'lucide-react';
import { auth } from '@/lib/firebase';
import {
  getSignInMethods,
  passwordSecurityErrorMessage,
  validateNewPassword,
} from '@/lib/password-security-core';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  disabled: boolean;
}) {
  const [show, setShow] = React.useState(false);
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          disabled={disabled}
          className="pr-10"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2 text-muted-foreground"
          onClick={() => setShow((s) => !s)}
          disabled={disabled}
          aria-label={show ? `Sembunyikan ${label}` : `Tampilkan ${label}`}
        >
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}

export function PasswordSecurityCard() {
  const { toast } = useToast();
  const [user, setUser] = React.useState<User | null>(auth.currentUser);
  const [providerIds, setProviderIds] = React.useState<string[]>(() =>
    (auth.currentUser?.providerData ?? []).map((p) => p.providerId),
  );
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const [googleVerified, setGoogleVerified] = React.useState(false);
  const [reauthMethod, setReauthMethod] = React.useState<'password' | 'google'>(
    'password',
  );
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [formError, setFormError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setProviderIds(
        (nextUser?.providerData ?? []).map((p) => p.providerId),
      );
      setGoogleVerified(false);
    });
    return unsubscribe;
  }, []);

  const methods = getSignInMethods(providerIds);
  const email = user?.email ?? null;

  const clearPasswords = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const refreshProviders = async (current: User) => {
    await current.reload().catch(() => undefined);
    setProviderIds(current.providerData.map((p) => p.providerId));
  };

  const fail = (error: unknown, title: string) => {
    const code = error instanceof FirebaseError ? error.code : '';
    toast({
      variant: 'destructive',
      title,
      description: passwordSecurityErrorMessage(code),
    });
  };

  const runBusy = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFormError(null);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const reauthenticateWithGoogle = async (current: User) => {
    const provider = new GoogleAuthProvider();
    if (current.email) {
      provider.setCustomParameters({ login_hint: current.email });
    }
    await reauthenticateWithPopup(current, provider);
  };

  // Akun Google tanpa password, langkah 1: verifikasi Google.
  const handleVerifyGoogle = () =>
    runBusy(async () => {
      const current = auth.currentUser;
      if (!current) {
        setFormError('Tidak ada pengguna yang login. Silakan login ulang.');
        return;
      }
      try {
        await reauthenticateWithGoogle(current);
        setGoogleVerified(true);
        toast({
          title: 'Verifikasi Google berhasil',
          description: 'Sekarang buat password untuk akun Anda.',
        });
      } catch (error) {
        fail(error, 'Verifikasi Google Gagal');
      }
    });

  // Akun Google tanpa password, langkah 2: tambah password.
  const handleAddPassword = (e: React.FormEvent) => {
    e.preventDefault();
    void runBusy(async () => {
      const current = auth.currentUser;
      if (!current || !current.email) {
        setFormError(
          'Akun Anda tidak punya alamat email, jadi password tidak bisa ditambahkan.',
        );
        return;
      }
      const validation = validateNewPassword(newPassword, confirmPassword);
      if (validation) {
        setFormError(validation);
        return;
      }
      try {
        // Verifikasi Google harus segar sebelum menautkan password.
        if (!googleVerified) await reauthenticateWithGoogle(current);
        const credential = EmailAuthProvider.credential(
          current.email,
          newPassword,
        );
        await linkWithCredential(current, credential);
        await refreshProviders(current);
        clearPasswords();
        setGoogleVerified(false);
        toast({
          title: 'Password berhasil ditambahkan!',
          description:
            'Sekarang Anda bisa login dengan Google atau dengan email + password.',
        });
      } catch (error) {
        fail(error, 'Gagal Menambah Password');
      }
    });
  };

  // Akun yang sudah punya password: ubah password.
  const handleChangePassword = (e: React.FormEvent) => {
    e.preventDefault();
    void runBusy(async () => {
      const current = auth.currentUser;
      if (!current || !current.email) {
        setFormError('Tidak ada pengguna yang login. Silakan login ulang.');
        return;
      }
      const useGoogle = methods.hasGoogle && reauthMethod === 'google';
      if (!useGoogle && !currentPassword) {
        setFormError('Password saat ini harus diisi.');
        return;
      }
      const validation = validateNewPassword(
        newPassword,
        confirmPassword,
        useGoogle ? undefined : currentPassword,
      );
      if (validation) {
        setFormError(validation);
        return;
      }
      try {
        if (useGoogle) {
          await reauthenticateWithGoogle(current);
        } else {
          const credential = EmailAuthProvider.credential(
            current.email,
            currentPassword,
          );
          await reauthenticateWithCredential(current, credential);
        }
        await updatePassword(current, newPassword);
        await refreshProviders(current);
        clearPasswords();
        toast({
          title: 'Berhasil!',
          description:
            'Password Anda telah diubah. Anda tetap login di perangkat ini.',
        });
      } catch (error) {
        fail(error, 'Gagal Mengubah Password');
      }
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-headline tracking-wider">
          Keamanan &amp; Password
        </CardTitle>
        <CardDescription>
          {methods.hasPassword
            ? 'Ubah password akun Anda. Demi keamanan, verifikasi dulu sebelum menyimpan yang baru.'
            : 'Akun Anda masuk dengan Google dan belum punya password. Tambahkan password agar bisa juga login dengan email + password.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-start gap-3 rounded-md border p-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1">
            <p className="text-sm text-muted-foreground">Metode masuk saat ini</p>
            <p className="font-semibold">{methods.label}</p>
            {email && (
              <p className="break-all text-sm text-muted-foreground">{email}</p>
            )}
          </div>
        </div>

        {!user ? (
          <p className="text-sm text-muted-foreground">
            Tidak ada pengguna yang login. Silakan login ulang untuk mengelola
            password.
          </p>
        ) : !email ? (
          <p className="text-sm text-muted-foreground">
            Akun Anda tidak punya alamat email, jadi password tidak bisa
            ditambahkan atau diubah di sini.
          </p>
        ) : !methods.hasPassword && methods.hasGoogle ? (
          <div className="w-full max-w-md space-y-6">
            {!googleVerified ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Langkah 1 dari 2: verifikasi akun Google Anda. Email akun
                  tidak diganti — password dibuat untuk email yang sama.
                </p>
                <Button
                  type="button"
                  onClick={handleVerifyGoogle}
                  disabled={busy}
                  className="w-full sm:w-auto"
                >
                  {busy && <Loader className="mr-2 h-4 w-4 animate-spin" />}
                  <KeyRound className="mr-2 h-4 w-4" />
                  Tambah Password — Verifikasi dengan Google
                </Button>
              </div>
            ) : (
              <form onSubmit={handleAddPassword} className="space-y-6">
                <p className="text-sm text-muted-foreground">
                  Langkah 2 dari 2: buat password baru (minimal 8 karakter)
                  untuk {email}.
                </p>
                <PasswordField
                  id="add-new-password"
                  label="Password Baru"
                  value={newPassword}
                  onChange={setNewPassword}
                  autoComplete="new-password"
                  disabled={busy}
                />
                <PasswordField
                  id="add-confirm-password"
                  label="Konfirmasi Password Baru"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  autoComplete="new-password"
                  disabled={busy}
                />
                <Button type="submit" disabled={busy} className="w-full sm:w-auto">
                  {busy && <Loader className="mr-2 h-4 w-4 animate-spin" />}
                  Simpan Password
                </Button>
              </form>
            )}
          </div>
        ) : methods.hasPassword ? (
          <form
            onSubmit={handleChangePassword}
            className="w-full max-w-md space-y-6"
          >
            {methods.hasGoogle && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">
                  Verifikasi dengan
                </legend>
                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="reauth-method"
                      value="password"
                      checked={reauthMethod === 'password'}
                      onChange={() => setReauthMethod('password')}
                      disabled={busy}
                    />
                    Password saat ini
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="reauth-method"
                      value="google"
                      checked={reauthMethod === 'google'}
                      onChange={() => setReauthMethod('google')}
                      disabled={busy}
                    />
                    Akun Google
                  </label>
                </div>
              </fieldset>
            )}
            {!(methods.hasGoogle && reauthMethod === 'google') && (
              <PasswordField
                id="current-password"
                label="Password Saat Ini"
                value={currentPassword}
                onChange={setCurrentPassword}
                autoComplete="current-password"
                disabled={busy}
              />
            )}
            <PasswordField
              id="change-new-password"
              label="Password Baru"
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
              disabled={busy}
            />
            <PasswordField
              id="change-confirm-password"
              label="Konfirmasi Password Baru"
              value={confirmPassword}
              onChange={setConfirmPassword}
              autoComplete="new-password"
              disabled={busy}
            />
            <Button type="submit" disabled={busy} className="w-full sm:w-auto">
              {busy && <Loader className="mr-2 h-4 w-4 animate-spin" />}
              Simpan Password Baru
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">
            Metode masuk akun Anda belum mendukung tambah atau ubah password di
            sini. Hubungi dukungan bila Anda perlu bantuan masuk akun.
          </p>
        )}

        {formError && (
          <p role="alert" className="max-w-md text-sm font-medium text-destructive">
            {formError}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
