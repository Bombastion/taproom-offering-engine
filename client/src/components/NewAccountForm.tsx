import { FormEvent, ReactNode, useState } from 'react';
import { errorMessage } from '../api';
import { MIN_PASSWORD_LENGTH } from '../auth';

type Props = {
  // Fields that go before the password, such as the email
  children?: ReactNode;
  // Checks those fields; returns what's wrong, or null
  validate?: () => string | null;
  submitLabel: string;
  onSubmit: (password: string, displayName: string | null) => Promise<unknown>;
};

// The name and password someone chooses when they come in through an invite or join link
export function NewAccountForm({ children, validate, submitLabel, onSubmit }: Props) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem =
      validate?.() ??
      (password.length < MIN_PASSWORD_LENGTH
        ? `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`
        : password !== confirm
          ? "The two passwords don't match."
          : null);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password, name.trim() || null);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {children}
      <label className="field-label">
        Your name (optional)
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" maxLength={100} />
      </label>
      <label className="field-label">
        Password
        <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
      </label>
      <p className="muted-sm">At least {MIN_PASSWORD_LENGTH} characters.</p>
      <label className="field-label">
        Confirm password
        <input className="field" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Sending…' : submitLabel}
      </button>
    </form>
  );
}
