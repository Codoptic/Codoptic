/**
 * Tic's face: one small character that shows what Tic is doing without a word. The same seven moods for every look, so a
 * person who changes the look loses nothing. Motion is in face.css and stops when the device asks for less of it; the
 * shapes of the eyes still tell the moods apart, and the label says the mood in words.
 */
import './face.css';

export type FaceState = 'idle' | 'listening' | 'thinking' | 'working' | 'asking' | 'done' | 'asleep';
export type FaceLook = 'tick' | 'orbit' | 'pip';

export const LOOK_WORDS: Record<FaceLook, string> = { tick: 'Tick', orbit: 'Orbit', pip: 'Pip' };

const STATE_WORDS: Record<FaceState, string> = {
  idle: 'ready',
  listening: 'listening',
  thinking: 'thinking',
  working: 'working',
  asking: 'waiting for your answer',
  done: 'done',
  asleep: 'paused',
};

/** Dark enough to read on every body colour, in both themes. */
const INK = '#141a33';

/** Two eyes around (x, y), drawn for the mood: open, happy arcs, or shut. */
function Eyes({ state, x, y, gap }: { state: FaceState; x: number; y: number; gap: number }) {
  const sides = [x - gap, x + gap];
  if (state === 'done') {
    return (
      <g className="tf-eyes">
        {sides.map((at) => <path key={at} d={`M${at - 4} ${y + 2}q4 -6 8 0`} fill="none" stroke={INK} strokeWidth={3} strokeLinecap="round" />)}
      </g>
    );
  }
  if (state === 'asleep') {
    return (
      <g className="tf-eyes">
        {sides.map((at) => <path key={at} d={`M${at - 4} ${y}q4 4 8 0`} fill="none" stroke={INK} strokeWidth={3} strokeLinecap="round" />)}
      </g>
    );
  }
  return (
    <g className="tf-eyes">
      {sides.map((at, index) => {
        // Asking raises one eye; listening opens both a little wider.
        const height = state === 'listening' ? 12 : state === 'asking' && index === 1 ? 12 : 10;
        return (
          <g key={at} className="tf-eye">
            <rect x={at - 3} y={y - height / 2} width={6} height={height} rx={3} fill={INK} />
            <circle cx={at + 1} cy={y - height / 2 + 2.5} r={1.2} fill="#fff" />
          </g>
        );
      })}
    </g>
  );
}

function Tick({ state, colour }: { state: FaceState; colour: string }) {
  return (
    <>
      <path className="tf-tuft" d="M25 10l6 6 11-12" fill="none" stroke={colour} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
      <rect x={8} y={15} width={48} height={44} rx={21} fill={colour} />
      <Eyes state={state} x={32} y={35} gap={9} />
      <path d={state === 'done' || state === 'listening' ? 'M27 46q5 5 10 0' : state === 'asking' ? 'M30 47h4' : 'M28 46q4 3 8 0'} fill="none" stroke={INK} strokeWidth={2.5} strokeLinecap="round" />
    </>
  );
}

function Orbit({ state, colour }: { state: FaceState; colour: string }) {
  return (
    <>
      <ellipse cx={32} cy={33} rx={29} ry={11} fill="none" stroke={colour} strokeOpacity={0.45} strokeWidth={2} transform="rotate(-18 32 33)" />
      <circle cx={32} cy={33} r={20} fill={colour} />
      <Eyes state={state} x={32} y={32} gap={8} />
      {/* The two moons are Codoptic's nodes: they go round faster while Tic works. */}
      <g className="tf-moons">
        <circle cx={59} cy={24} r={4.5} fill={colour} />
        <circle cx={6} cy={42} r={3} fill={colour} />
      </g>
    </>
  );
}

function Pip({ state, colour }: { state: FaceState; colour: string }) {
  return (
    <>
      <g className="tf-hand">
        <path d="M32 20V8" stroke={colour} strokeWidth={3.5} strokeLinecap="round" />
        <circle cx={32} cy={7} r={4.5} fill={colour} />
      </g>
      <path d="M32 17c16 0 25 11 25 24 0 12-10 18-25 18S7 53 7 41c0-13 9-24 25-24Z" fill={colour} />
      <Eyes state={state} x={32} y={38} gap={10} />
      <g fill="#fff" fillOpacity={0.35}>
        <ellipse cx={15} cy={46} rx={4} ry={2.5} />
        <ellipse cx={49} cy={46} rx={4} ry={2.5} />
      </g>
    </>
  );
}

const LOOKS = { tick: Tick, orbit: Orbit, pip: Pip };

export interface FaceProps {
  state: FaceState;
  /** The Tic's own colour, as a hex value. */
  colour: string;
  look?: FaceLook;
  size?: number;
  name?: string;
  /** For a face beside words that already say the same. */
  decorative?: boolean;
  className?: string;
}

export function Face({ state, colour, look = 'orbit', size = 32, name = 'Tic', decorative = false, className = '' }: FaceProps) {
  const Look = LOOKS[look];
  return (
    <svg
      className={`tic-face ${className}`}
      data-state={state}
      data-look={look}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': `${name} is ${STATE_WORDS[state]}` })}
      focusable="false"
    >
      {(state === 'listening' || state === 'asking') && <circle className="tf-ring" cx={32} cy={36} r={29} fill="none" stroke={colour} strokeWidth={2} />}
      <g className="tf-body">
        <Look state={state} colour={colour} />
      </g>
      {state === 'thinking' && (
        <g className="tf-dots" fill={colour}>
          <circle cx={47} cy={12} r={2.2} />
          <circle cx={54} cy={8} r={2.8} />
          <circle cx={61} cy={5} r={3} />
        </g>
      )}
      {state === 'asleep' && <path className="tf-z" d="M48 6h10l-10 10h10" fill="none" stroke={colour} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}
