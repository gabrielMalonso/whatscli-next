import { useEffect, useState } from 'react';
import { chooseDownloads, downloadsFolder } from '../bridge.ts';
import { Option, Switch, Trouble } from './controls.tsx';
import type { Use } from './controls.tsx';

/** Where the files of messages go. Only the Rust side knows where that is. */
export function Downloading(use: Use) {
  const [folder, setFolder] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => void downloadsFolder().then(setFolder), []);
  const change = async () => {
    setFailed(false);
    try {
      const chosen = await chooseDownloads();
      if (chosen !== null) setFolder(chosen);
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <h3>Arquivos baixados</h3>
      <Option icon="folder" label="Pasta" full="Pasta dos arquivos baixados">
        <small>
          <bdi>{folder}</bdi>
        </small>
        <button
          type="button"
          aria-label="Mudar a pasta dos arquivos baixados"
          onClick={() => void change()}
        >
          Mudar
        </button>
      </Option>
      <Trouble said={failed ? 'Não foi possível mudar a pasta.' : null} />
      <Switch
        {...use}
        name="askWhere"
        icon="save"
        label="Perguntar onde salvar"
      />
    </>
  );
}
