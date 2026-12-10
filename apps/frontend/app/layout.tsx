import type { Metadata } from 'next';
import { ThemeProvider } from '../components/theme-provider';
import { AppShell } from '../components/app-shell';
import { Providers } from './providers';
import './globals.css';
import { APP_NAME } from '../lib/app-name';
import { DesktopWindowFrame } from '../components/desktop-window-frame';

export const metadata: Metadata = {
  title: APP_NAME,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          <Providers>
            <DesktopWindowFrame>
              <AppShell>{children}</AppShell>
            </DesktopWindowFrame>
          </Providers>
        </ThemeProvider>
      </body>
    </html>
  );
}
