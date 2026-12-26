import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { InlineScript } from '@/components/shell/InlineScript';

export const metadata: Metadata = {
  title: 'Codoptic',
  description: 'Follow and steer the agents on your Mac.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icon.png', apple: '/apple-touch-icon.png' },
  appleWebApp: { capable: true, title: 'Codoptic', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#11131c' },
  ],
};

/** The phone follows the phone: its own choice, or light and dark with the system. */
const THEME = `try{var t=localStorage.getItem('codoptic:phone-theme');document.documentElement.dataset.theme=t==='light'||t==='dark'?t:matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}catch(e){}`;

export default function PhoneLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <InlineScript html={THEME} />
      {children}
    </>
  );
}
