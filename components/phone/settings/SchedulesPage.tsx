'use client';

import type { PageProps } from './SettingsScreen';

export function SchedulesPage({ live }: PageProps) {
  return <p className="text-base text-ink-300">{live ? '' : 'No connection to your Mac.'}</p>;
}
