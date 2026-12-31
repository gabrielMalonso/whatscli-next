import { useEffect, useRef, useState } from 'react';
import { size } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { SaveFile } from '../media/Document.tsx';
import { fileNameOf, plainOf } from '../media/look.ts';
import {
  Arriving,
  Failure,
  closeOver,
  useFile,
  useScene,
} from '../media/scene.tsx';
import { decode, mostBytes } from './decode.ts';
import { Frame } from './Frame.tsx';
import { tableOf } from './table.ts';
import './plain.css';

type Read = ReturnType<typeof decode> & {
  bytes: number;
  table: ReturnType<typeof tableOf>;
};

async function readOf(blob: Blob, isTable: boolean): Promise<Read> {
  // One more, which says that it goes on.
  const start = await blob.slice(0, mostBytes + 1).arrayBuffer();
  const { text, cut } = decode(new Uint8Array(start));
  const table = isTable ? tableOf(text, cut) : null;
  return { text, cut, bytes: blob.size, table };
}

/** What of a large file is not here, or null. */
const missing = ({ table, cut, bytes }: Read): string | null =>
  table?.more
    ? `Só as ${table.rows.length.toLocaleString('pt-BR')} primeiras linhas estão aqui.`
    : !table && cut
      ? `Só o começo está aqui: ${size(mostBytes)} de ${size(bytes)}.`
      : null;

/** A text or a CSV over the app, only to read. What is in it is drawn as letters, and nothing else. */
export function Plain({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const { files, go } = useScene();
  const file = useFile(message, 'text', true);
  const blob = file?.state === 'held' ? file.blob : null;
  const [read, setRead] = useState<Read | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const media = message.media!;
  const name = fileNameOf(media);
  const isTable = plainOf(media) === 'table';
  useEffect(() => {
    if (!blob) return;
    let here = true;
    void readOf(blob, isTable).then((read) => here && setRead(read));
    return () => {
      here = false;
    };
  }, [blob, isTable]);
  // The keys that scroll are of what has the keyboard, which can be a button around it.
  useEffect(() => {
    if (document.activeElement?.matches('body, .viewer .shuts'))
      sheet.current?.focus();
    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (/^(Arrow|Page|Home$|End$)/.test(key)) sheet.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [read]);
  const refused =
    file?.state === 'failed' && file.code === 'MEDIA_TYPE'
      ? 'Não é um arquivo de texto.'
      : read?.text === ''
        ? 'O arquivo está vazio.'
        : null;
  const left = read && missing(read);
  return (
    <Frame
      name={name}
      className="reading"
      title={
        <span className="file" dir="auto">
          {name}
        </span>
      }
      save={<SaveFile message={message} />}
      onGo={() => go(message.id!)}
      onClose={onClose}
    >
      {refused ? (
        <div className="trouble">
          <span role="status">{refused}</span>
          <SaveFile message={message} />
        </div>
      ) : file?.state === 'failed' ? (
        <Failure
          failed={file}
          onRetry={(reupload) => files.retry(message.key, reupload)}
        />
      ) : !read ? (
        <Arriving
          arrived={file?.state === 'waiting' ? file.arrived : 0}
          message={message}
          onCancel={closeOver}
        />
      ) : read.table ? (
        <div ref={sheet} className="leaf cells" tabIndex={0}>
          <Cells {...read.table} />
        </div>
      ) : (
        <div ref={sheet} className="desk" tabIndex={0}>
          <pre className="leaf">{read.text}</pre>
        </div>
      )}
      {left && (
        <div className="bar">
          <span role="status">{left}</span>
          <SaveFile message={message} />
        </div>
      )}
    </Frame>
  );
}

function Cells({ rows, columns }: { rows: string[][]; columns: number }) {
  const [first, ...others] = rows;
  // A row can have fewer than the others.
  const all = Array.from({ length: columns }, (_, at) => at);
  return (
    <table>
      <thead>
        <tr>
          {all.map((at) => (
            <th key={at}>{first![at]}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {others.map((row, index) => (
          <tr key={index}>
            {all.map((at) => (
              <td key={at}>{row[at]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
