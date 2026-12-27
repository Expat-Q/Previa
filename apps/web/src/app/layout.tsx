import type { Metadata } from "next";
import { AppHeader } from "@/components/AppHeader";
import { AppFooter } from "@/components/AppFooter";
import "./globals.css";

export const metadata: Metadata = {
  title: "Previa — Pre-Execution Risk Gate on Stellar",
  description:
    "Previa screens every swap or transfer on Stellar before signing. Clean executes. Risky blocks. Uncertain asks a human.",
  icons: {
    icon: "/previa-logo.jpg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
        />
      </head>
      <body className="flex min-h-screen flex-col bg-[var(--bg)] font-sans text-[var(--ink)] antialiased selection:bg-[#B68D40]/20 selection:text-[var(--ink)]">
        <AppHeader />
        <main className="min-w-0 flex-1">{children}</main>
        <AppFooter />
      </body>
    </html>
  );
}
