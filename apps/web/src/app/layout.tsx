import type { Metadata, Viewport } from 'next';
// Self-hosted IBM Plex fonts (SIL Open Font License 1.1; @fontsource MIT packaging) — no build-time network access
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './globals.css';
import { AuthProvider } from '@/context/auth-context';

export const metadata: Metadata = {
  title: 'OMNiGRC — Enterprise GRC Platform',
  description: 'Risk, assets, and controls — one register, four frameworks, no spreadsheets.',
  icons: {
    icon: '/favicon.ico',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="omni-root font-sans" data-demo-mode={process.env.DEMO_MODE === 'true' ? 'true' : undefined}>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}

