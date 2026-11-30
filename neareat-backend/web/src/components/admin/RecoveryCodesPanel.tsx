import { useId, useState } from 'react';
import { Button } from '../Button';
import { Alert } from '../Feedback';
import { copyText, downloadTextFile, recoveryCodesText } from '../../utils/adminMfa';
import { toast } from '../../store/toastStore';

/**
 * Kurtarma kodları — BİR KEZ gösterilir (FAZ2-ANALIZ §3-A.6). "Kaydettim" işaretlenmeden
 * devam düğmesi pasif. Kodlar yalnızca bu bileşenin prop'unda (bellekte) yaşar.
 */
export function RecoveryCodesPanel({ codes, account, onContinue, continueLabel = 'Panele geç' }: {
  codes: string[];
  account?: string | null;
  onContinue: () => void;
  continueLabel?: string;
}) {
  const [saved, setSaved] = useState(false);
  const checkId = useId();
  const text = recoveryCodesText(codes, account);

  async function onCopy() {
    const ok = await copyText(codes.join('\n'));
    toast(ok ? 'Kodlar panoya kopyalandı.' : 'Kopyalanamadı. Kodları indirin ya da elle not alın.', ok ? 'success' : 'error');
  }

  return (
    <div className="stack">
      <Alert tone="warning" title="Bu kodlar yalnızca bir kez gösterilir.">
        Telefonunuza erişemezseniz bu kodlardan biriyle giriş yaparsınız. Her kod bir kez kullanılır. Güvenli bir yere kaydedin.
      </Alert>
      <ol className="recovery-codes" aria-label="Kurtarma kodları">
        {codes.map((c) => <li key={c} className="log">{c}</li>)}
      </ol>
      <div className="row">
        <Button variant="secondary" icon="list" onClick={onCopy}>Kopyala</Button>
        <Button variant="secondary" icon="upload" onClick={() => downloadTextFile('eatlas-kurtarma-kodlari.txt', text)}>İndir (.txt)</Button>
      </div>
      <label className="check" htmlFor={checkId}>
        <input id={checkId} type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>Kurtarma kodlarımı güvenli bir yere kaydettim.</span>
      </label>
      <Button variant="primary" block disabled={!saved} onClick={onContinue}>{continueLabel}</Button>
    </div>
  );
}
