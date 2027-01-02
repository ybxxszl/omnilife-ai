import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import { ConfirmProvider } from '@/components/ConfirmDialog';

import './globals.css';

export const metadata: Metadata = {
  title: 'OmniLife AI',
  description: 'Your all-in-one personal AI hub for life and work.',
};

export const viewport: Viewport = {
  themeColor: '#060810',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
