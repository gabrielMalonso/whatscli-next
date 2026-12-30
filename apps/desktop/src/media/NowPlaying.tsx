import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent } from 'react';
import { initialsOf } from '../account.tsx';
import type { Part } from '../account.tsx';
import type { Message } from '../conversation/message.ts';
import { Avatar } from '../list/Avatar.tsx';
import { IconButton } from '../list/IconButton.tsx';
import { unnamed } from '../list/text.ts';
import { Tint, tinted } from '../tint.tsx';
import { Clock, Play } from './Controls.tsx';
import { levelsOf } from './look.ts';
import type { Playing } from './player.ts';
import { Ribbon } from './Ribbon.tsx';
import { player, sights } from './scene.tsx';
import { Track } from './Track.tsx';
import './now.css';

type NowProps = {
  /** Null once the account is off or gone. */
  partOf: (account: string) => Part | null;
  /** The account on screen, or null for all of them: another one says which it is. */
  here: string | null;
  onGo: (account: string, message: Message) => void;
  /** Below the list, in a chat without one beside it, or below what covers both. */
  at: 'list' | 'chat' | 'page';
};

/** The audio in the player, while its message is not on screen. It stands in one place at a time. */
export function NowPlaying(props: NowProps) {
  const playing = useSyncExternalStore(player.subscribe, player.audio);
  const chat = useSyncExternalStore(sights.subscribe, sights.chat);
  const seen = useSyncExternalStore(sights.subscribe, sights.any);
  const part = playing && props.partOf(playing.account);
  // Its account was turned off.
  const lost = playing !== null && !part;
  useLayoutEffect(() => {
    if (lost) player.close();
  }, [lost]);
  const connected = part?.account.status === 'connected';
  const { account = null, key = null } = playing ?? {};
  useEffect(() => {
    if (connected && account !== null && key !== null)
      return chat?.follow(key, () => player.close());
  }, [chat, connected, account, key]);
  if (!playing?.message || !part || seen) return null;
  return (
    <Tint color={part.color}>
      <Line
        // Another audio is another line: a drag that ended the last one must not go on in it.
        key={`${playing.account} ${playing.key}`}
        {...props}
        part={part}
        playing={playing}
        message={playing.message}
      />
    </Tint>
  );
}

/** The person can be writing meanwhile: the keyboard stays there. */
const stay = (event: MouseEvent) => event.preventDefault();

function Line({
  part,
  here,
  at,
  onGo,
  playing,
  message,
}: Omit<NowProps, 'partOf'> & {
  part: Part;
  playing: Playing;
  message: Message;
}) {
  const { account } = part;
  const { people } = part.model;
  const { jid, participant, fromMe } = message;
  const { seconds, waveform, voice } = message.media!;
  useSyncExternalStore(people.subscribe, people.snapshot);
  const group = jid.endsWith('@g.us');
  const from = (!fromMe && participant) || jid;
  useLayoutEffect(() => people.want([jid, from]), [people, jid, from]);
  // As the header of its chat says it: the list of this account may never have been read.
  const title = people.name(jid, sights.chat()?.title());
  const name = from === jid ? title : people.name(from);
  const length = playing.length ?? seconds ?? 0;
  const { key, time } = playing;
  const now = useCallback(
    () =>
      length ? Math.min(1, player.timeOf(account.account, key) / length) : 0,
    [length, account.account, key],
  );
  const levels = useMemo(() => levelsOf(waveform), [waveform]);
  const loading = playing.playing && !playing.begun;
  return (
    <div
      className={`now-playing at-${at}`}
      role="group"
      aria-label="Tocando"
      onMouseDown={stay}
    >
      <div className="audio">
        <Play
          playing={playing.playing}
          loading={loading}
          onClick={() => player.turn()}
        />
        <span className="who">
          <Avatar
            account={account.account}
            jid={from}
            name={name === unnamed(from) ? null : name}
          />
          {here !== account.account && (
            <span
              {...tinted(part.color, 'tile')}
              role="img"
              aria-label={account.name}
              title={account.name}
            >
              {initialsOf(account)}
            </span>
          )}
        </span>
        <div className="what">
          <button
            type="button"
            className="teller"
            title="Ir para a mensagem"
            aria-label={`Ir para a mensagem de ${fromMe ? 'Você' : name}`}
            onClick={() => onGo(account.account, message)}
          >
            <bdi>{fromMe ? 'Você' : name}</bdi>
            {(group || fromMe) && (
              <span>
                {group ? 'em' : 'para'} <bdi>{title}</bdi>
              </span>
            )}
          </button>
          {!playing.here && account.status !== 'connected' ? (
            <span className="trouble" role="status">
              Sem conexão com a conta
            </span>
          ) : (
            <div className="wave">
              <Track
                time={time}
                length={length}
                disabled={loading}
                onStart={(time) => player.turnTo(time)}
                onSeek={(time) => player.seek(time)}
              >
                <Ribbon
                  levels={levels}
                  part={length ? Math.min(1, time / length) : 0}
                  playing={playing.playing && !loading ? now : null}
                />
              </Track>
            </div>
          )}
        </div>
        <Clock time={time} length={length} voice={voice} playing={playing} />
        <IconButton
          className="close only-icon"
          name="Fechar"
          icon="close"
          onClick={() => player.close()}
        />
      </div>
    </div>
  );
}
