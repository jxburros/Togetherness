import { useEffect, useState } from 'react';

/** What decides how an agent is drawn: its default block, and the picture that replaces it if there is one. */
export interface Look {
  look: number;
  picture: string | null;
}

type Point = [number, number];

// One family of blocks, as in a quilt: a square with straight cuts, in two shades of one cloth.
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
 * matched to its patches on files.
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
