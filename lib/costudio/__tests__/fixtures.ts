import type { Project, Shot } from '../types';

export function shot(id: string, extra: Partial<Shot> = {}): Shot {
  return {
    id,
    name: id,
    scene: 'main',
    picture: `picture of ${id}`,
    action: '',
    references: [],
    line: '',
    title: null,
    seconds: 4,
    move: 'hold',
    cut: 'cut',
    takes: [],
    still: null,
    clip: null,
    ...extra,
  };
}

export function project(extra: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    title: 'Bakery',
    idea: 'A bakery opens on Main Street.',
    purpose: 'Get people in the door',
    audience: 'Local families',
    formats: ['16:9'],
    look: 'warm film grain',
    brand: { ink: '#111111', paper: '#ffffff', accent: '#c2410c', font: 'Inter' },
    references: [{ id: 'owner', name: 'The owner', kind: 'person', look: 'woman, 50s, apron', asset: null }],
    shots: [shot('s1'), shot('s2', { seconds: 6 }), shot('s3')],
    voice: { on: true, engine: 'mac', name: 'Samantha', rate: 170 },
    music: { asset: null, title: '', level: 0.3 },
    captions: { on: true, style: 'plain' },
    budgetCents: 0,
    rev: 0,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}
