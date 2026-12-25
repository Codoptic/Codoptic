import './globals.css';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { InlineScript } from '@/components/shell/InlineScript';
import { AlertListener } from '@/components/alerts/AlertListener';
import { CommandPaletteProvider } from '@/components/command-palette/CommandPaletteProvider';

export const metadata: Metadata = {
  title: 'Codoptic: diagram-as-code',
  description: 'Open-source local diagram-as-code editor and agentic repo explorer.',
  // The browser extension refuses to read or use a page that has this: it is where the agent's actions are approved.
  other: { 'codoptic-app': '1' },
  // Motivation vs Logic: reuse the brand mark so the tab favicon matches the header logo.
    // Root Cause vs Logic: hashed runtime assets never registered as the browser favicon, so point metadata to the static `/logo.png`.
  icons: {
      icon: '/logo.png',
      shortcut: '/logo.png',
  },
};

const THEME_BEFORE_PAINT = `try{var t=JSON.parse(localStorage.getItem('codoptic:ui-preferences:v1')||'{}').theme;document.documentElement.dataset.theme=t==='light'?'light':'dark'}catch(e){document.documentElement.dataset.theme='dark'}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* The saved theme is set before the first paint, so a light theme never flashes dark. */}
        <InlineScript html={THEME_BEFORE_PAINT} />
      </head>
      <body className="bg-ink-950 text-ink-100">
        <CommandPaletteProvider>{children}</CommandPaletteProvider>
        <AlertListener />
      </body>
    </html>
  );
}
