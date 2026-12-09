import type { Metadata } from "next";
import { DeferredWebFonts } from "@/components/providers/deferred-web-fonts";
import { QueryProvider } from "@/components/providers/query-provider";
import { ServiceProvider } from "@/lib/di/service-provider";
import { GlobalErrorBoundary } from "@/components/error-boundary/global-error-boundary";
import { DesktopIslandSyncHost } from "@/components/desktop/desktop-island-sync-host";
import { registerServices } from "@/services/register-services";
import "./globals.css";
import "@/styles/auris-theme.css";
// Loaded LAST so the redesign tokens + structural overrides win the cascade.
import "@/styles/auris-redesign.css";
import "@/styles/app-palette.css";
// Notes-specific presentation follows the shell skins and consumes its theme tokens.
import "@/components/notes-v2/notes-document-presentation.css";
import "@/components/notes-v2/terminal/notes-terminal-presentation.css";

// Register services on module load
registerServices();

export const metadata: Metadata = {
  title: "Auris",
  description: "Auris — language learning through listening and shadowing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>
        <DeferredWebFonts />
        <GlobalErrorBoundary>
          <ServiceProvider>
            <QueryProvider>
              <DesktopIslandSyncHost />
              <div className="app-shell">
                <div className="app-shell__body">{children}</div>
              </div>
            </QueryProvider>
          </ServiceProvider>
        </GlobalErrorBoundary>
      </body>
    </html>
  );
}
