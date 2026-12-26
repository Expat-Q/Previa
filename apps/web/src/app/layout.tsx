import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { AppHeader } from "@/components/AppHeader";
import { AppFooter } from "@/components/AppFooter";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
  display: "swap",
});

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
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="flex min-h-screen flex-col bg-[var(--bg)] font-sans text-[var(--ink)] antialiased selection:bg-[#B68D40]/20 selection:text-[var(--ink)]">
        <AppHeader />
        <main className="min-w-0 flex-1">{children}</main>
        <AppFooter />
      </body>
    </html>
  );
}
