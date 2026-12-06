import { forwardRef, useId, type ClipboardEvent } from 'react';
import { Icon } from './Icon';

export interface OtpInputProps {
  id?: string;
  label: string;
  value: string;
  onChange: (digits: string) => void;
  /** 6. hane girildiğinde (yazarak ya da yapıştırarak) bir kez çağrılır. */
  onComplete?: (digits: string) => void;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  length?: number;
}

export function onlyDigits(v: string, length = 6): string {
  return v.replace(/\D/g, '').slice(0, length);
}

/**
 * 2FA kodu (BILESENLER §2 `OtpInput`): `.input.otp`, yalnızca rakam, `inputmode="numeric"`,
 * `autocomplete="one-time-code"`. Yapıştırmada rakam dışı karakterler (boşluk/tire) atılır.
 * Hata metni `aria-live="assertive"` bölgesinde → ekran okuyucuya duyurulur.
 */
export const OtpInput = forwardRef<HTMLInputElement, OtpInputProps>(function OtpInput(
  { id, label, value, onChange, onComplete, error, hint, disabled, autoFocus, length = 6 }, ref,
) {
  const autoId = useId();
  const inputId = id ?? `otp-${autoId}`;
  const errId = `${inputId}-err`;
  const hintId = hint ? `${inputId}-hint` : undefined;

  function update(raw: string) {
    const next = onlyDigits(raw, length);
    if (next === value) return;
    onChange(next);
    if (next.length === length) onComplete?.(next);
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    if (!text) return;
    e.preventDefault();
    update(text);
  }

  return (
    <div className="field">
      <label className="label" htmlFor={inputId}>{label}</label>
      <input
        ref={ref}
        id={inputId}
        className="input otp"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={length}
        placeholder={'•'.repeat(length)}
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={[error ? errId : null, hintId].filter(Boolean).join(' ') || undefined}
        onChange={(e) => update(e.target.value)}
        onPaste={onPaste}
      />
      <div aria-live="assertive" aria-atomic="true">
        {error && <span className="error-text" id={errId}><Icon name="alert" />{error}</span>}
      </div>
      {hint && <span className="hint" id={hintId}>{hint}</span>}
    </div>
  );
});
