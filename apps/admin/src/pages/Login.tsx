import { Button, Card, Field, Input } from '@spacendigital/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, auth } from '../api.js';

/** Staff sign-in: POST /api/v1/auth/login, token kept for this tab. */
export function LoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50 p-4">
      <div className="w-full max-w-sm">
        <Card title="Sign in to spcnd-ecom">
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              setBusy(true);
              setError(null);
              try {
                await auth.login(String(form.get('email')), String(form.get('password')));
                navigate('/', { replace: true });
              } catch (err) {
                setError(err instanceof ApiError ? err.message : 'Sign-in failed');
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="Email">
              <Input type="email" name="email" required autoComplete="username" />
            </Field>
            <Field label="Password">
              <Input type="password" name="password" required autoComplete="current-password" />
            </Field>
            {error && (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-800">
                {error}
              </p>
            )}
            <Button type="submit" className="w-full justify-center" disabled={busy}>
              Sign in
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
