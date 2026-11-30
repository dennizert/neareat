import { useCallback, useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../api/client';

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  setData: (fn: (prev: T | null) => T | null) => void;
}

/**
 * Bir bölümün verisini yükler; hata yalnızca o bölümde gösterilir ("tekrar dene"). `deps`
 * değişince yeniden yükler; geç gelen eski yanıt yenisini ezmez.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], fallbackError = 'Veriler yüklenemedi.'): AsyncState<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const d = await fnRef.current();
      if (id === seq.current) setDataState(d);
    } catch (err) {
      if (id === seq.current) setError(getErrorMessage(err, fallbackError));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [fallbackError]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, deps);

  const setData = useCallback((f: (prev: T | null) => T | null) => setDataState(f), []);
  return { data, loading, error, reload, setData };
}
