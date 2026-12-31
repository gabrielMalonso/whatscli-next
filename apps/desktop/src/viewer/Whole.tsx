import type { Message } from '../conversation/message.ts';
import { SaveFile } from '../media/Document.tsx';
import { goesWhole, useScene } from '../media/scene.tsx';

/** What still has all of a file that is not all seen here: "Baixar", or that it leaves whole. */
export const Whole = ({ message }: { message: Message }) =>
  useScene().takeOut ? (
    <span role="status">{goesWhole}</span>
  ) : (
    <SaveFile message={message} />
  );
