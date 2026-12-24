import { useEffect, useState } from 'react';

/** What decides how an agent is drawn: its default block, and the picture that replaces it if there is one. */
export interface Look {
  look: number;
  picture: string | null;
}

type Point = [number, number];

// One family of quilt blocks: a square with straight cuts, in two shades of one cloth.
const T = 1 / 3;
const CUTS: Point[][][] = [
  [[[0, 0], [1, 1], [0, 1]]], // half triangle
  [[[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]], // diamond
  [[[0, T], [1, T], [1, 2 * T], [0, 2 * T]]], // rail
  [[[0, 0], [1, 0], [0.5, 0.5]], [[0, 1], [1, 1], [0.5, 0.5]]], // hourglass
  [[[T, 0], [2 * T, 0], [2 * T, T], [1, T], [1, 2 * T], [2 * T, 2 * T], [2 * T, 1], [T, 1], [T, 2 * T], [0, 2 * T], [0, T], [T, T]]], // cross
  [[[0, 1], [0.5, 0], [1, 1]]], // goose
  [[[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]]], // four patch
  [[[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]]], // square in a square
];
export const LOOKS = CUTS.length;

// Past eight agents the same blocks come round again in different cloths.
const cloth = (look: number) => (look + 3 * Math.floor(look / LOOKS)) % LOOKS;
export const clothColor = (look: number) => `var(--cloth-${cloth(look)})`;
export const cutColor = (look: number) => `var(--cut-${cloth(look)})`;

function Cut({ look, x = 0, y = 0, size, turns = 0, fill }: { look: number; x?: number; y?: number; size: number; turns?: number; fill?: string }) {
  const place = ([u, v]: Point) => {
    for (let i = 0; i < turns; i += 1) [u, v] = [1 - v, u];
    return `${x + u * size},${y + v * size}`;
  };
  return <>{CUTS[look % LOOKS]!.map((shape, index) => <polygon key={index} points={shape.map(place).join(' ')} fill={fill ?? cutColor(look)} />)}</>;
}

function Block({ look }: { look: number }) {
  return (
    <svg viewBox="0 0 60 60" aria-hidden="true">
      <rect width="60" height="60" fill={clothColor(look)} />
      <Cut look={look} size={60} />
    </svg>
  );
}

/**
 * An agent's icon. A picture is edged in the agent's cloth, so it can still be
 * matched to its patches in the quilt and on files.
 */
export function AgentIcon({ agent, size, src }: { agent: Look; size: number; /** A picture not saved yet. */ src?: string | null }) {
  const source = src === undefined ? (agent.picture ? `/api/pictures/${agent.picture}` : null) : src;
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [source]);
  const picture = source && !broken;
  return (
    <span className={picture ? 'icon pictured' : 'icon'} style={{ width: size, height: size, borderColor: clothColor(agent.look) }}>
      {picture ? <img src={source} alt="" onError={() => setBroken(true)} /> : <Block look={agent.look} />}
    </span>
  );
}

/** A file as a four-patch: the blocks of everyone who changed it, in turn. */
export function FileBlock({ looks }: { looks: number[] }) {
  const shown = looks.length ? looks : [0];
  // Diagonal pairs match for one or two agents; three or four each get a corner.
  const order = shown.length <= 2 ? [0, shown.length - 1, shown.length - 1, 0] : [0, 1, 2, shown.length > 3 ? 3 : 0];
  return (
    <svg className="file-block" viewBox="0 0 120 120" aria-hidden="true">
      {order.map((which, corner) => {
        const look = shown[which]!;
        const [x, y] = [60 * (corner % 2), 60 * Math.floor(corner / 2)];
        return (
          <g key={corner}>
            <rect x={x} y={y} width="60.5" height="60.5" fill={clothColor(look)} />
            <Cut look={look} x={x} y={y} size={60} turns={[0, 1, 3, 2][corner]} />
          </g>
        );
      })}
    </svg>
  );
}

export interface QuiltData {
  unit: number;
  size: number;
  patches: Array<{ agentId: string | null; live: boolean }>;
}

const P = 52;

/** The calls made so far in one low strip, however many there are; the whole cloth is a click away. */
export function QuiltView({ quilt, agents, live }: { quilt: QuiltData; agents: Array<Look & { id: string; name: string; calls: number }>; live: boolean }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (!quilt.patches.length && !live) return null;
  const whole = chosen ?? live;
  return (
    <div className="quilt-view">
      <Quilt quilt={quilt} agents={agents} strip={!whole} />
      <button className="btn link small flush" aria-expanded={whole} onClick={() => setChosen(!whole)}>{whole ? 'Fold the quilt' : 'Show the full quilt'}</button>
    </div>
  );
}

const STRIP_REM = 2;

/** The run so far: one patch per model call, on a cloth with room for as many as the run may make. */
function Quilt({ quilt, agents, strip }: { quilt: QuiltData; agents: Array<Look & { id: string; name: string; calls: number }>; strip: boolean }) {
  const made = Math.max(1, quilt.patches.length);
  // A strip has no empty cloth, and gets smaller patches instead of more height.
  const size = strip ? made : quilt.size;
  const columns = strip ? (made <= 40 ? made : Math.ceil(Math.sqrt(made * 40))) : size > 120 ? 48 : 24;
  const rows = Math.ceil(size / columns);
  const looks = new Map(agents.map((agent) => [agent.id, agent.look]));
  const label = `Quilt of the run's model calls. ${agents.map((agent) => `${agent.name}: ${agent.calls}`).join(', ')}.`;
  // The last row stops where the limit does.
  const tail = size - (rows - 1) * columns;
  return (
    <figure className="quilt" style={strip && rows === 1 ? { maxWidth: `${columns * STRIP_REM}rem` } : undefined}>
      <svg viewBox={`0 0 ${columns * P} ${rows * P}`} role="img" aria-label={label}>
        {Array.from({ length: rows }, (_, row) => (
          <rect key={row} x="0" y={row * P} width={(row === rows - 1 ? tail : columns) * P} height={strip ? P : P - 1} fill="var(--empty)" />
        ))}
        {quilt.patches.map((patch, index) => {
          const look = looks.get(patch.agentId ?? '') ?? 0;
          const [x, y] = [(index % columns) * P, Math.floor(index / columns) * P];
          return patch.live ? (
            <g key={index}>
              <rect x={x + 5} y={y + 5} width={P - 10} height={P - 10} fill="none" stroke={`var(--line-${cloth(look)})`} strokeWidth="2" strokeDasharray="6 4" />
              <Cut look={look} x={x + 14} y={y + 14} size={P - 28} fill={`var(--line-${cloth(look)})`} />
            </g>
          ) : (
            <g key={index}>
              <rect x={x} y={y} width={P + (index % columns === columns - 1 ? 0 : 0.5)} height={P} fill={clothColor(look)} />
              <Cut look={look} x={x} y={y} size={P} />
            </g>
          );
        })}
      </svg>
      {quilt.unit > 1 ? <figcaption className="small muted">Each patch stands for {quilt.unit} calls.</figcaption> : null}
    </figure>
  );
}
