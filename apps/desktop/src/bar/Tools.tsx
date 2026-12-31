import { lazy, Suspense, useSyncExternalStore } from 'react';
import type { Agents } from '../agents/agents.ts';
import { Icon } from '../list/icons.tsx';
import { update } from '../updating/told.ts';

/** Most of the time there is no newer version to say. */
const Line = lazy(async () => ({
  default: (await import('../updating/Updating.tsx')).Line,
}));

/** What agents did, in every account. A mark says that something of it needs the person. */
function Robot({ agents, onChoose }: { agents: Agents; onChoose: () => void }) {
  const needed = useSyncExternalStore(agents.subscribe, agents.needsYou);
  return (
    <button
      type="button"
      className="only-icon"
      title={needed ? 'Agentes, algo precisa de você' : 'Agentes'}
      // As the settings: the keyboard goes back to where it was.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
    >
      <span className="robot" aria-hidden="true">
        <Icon name="agent" />
        {needed && <i />}
      </span>
    </button>
  );
}

/** At the foot of the list. */
export function Tools({
  agents,
  inert,
  onSettings,
  onAgents,
}: {
  agents: Agents;
  inert: boolean;
  onSettings: () => void;
  onAgents: () => void;
}) {
  const told = useSyncExternalStore(update.subscribe, update.snapshot);
  return (
    <div className="tools" inert={inert}>
      <button
        type="button"
        className="only-icon"
        title="Configurações"
        // The keyboard stays where it was, to go back there.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onSettings}
      >
        <Icon name="gear" />
      </button>
      <Robot agents={agents} onChoose={onAgents} />
      {told && (
        <Suspense>
          <Line told={told} />
        </Suspense>
      )}
    </div>
  );
}
