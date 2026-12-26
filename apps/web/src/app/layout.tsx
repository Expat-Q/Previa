import type { Metadata } from "next";
import {
  Instrument_Serif,
  Inter_Tight,
  JetBrains_Mono,
} from "next/font/google";
import { AppHeader } from "@/components/AppHeader";
import { AppFooter } from "@/components/AppFooter";
import "./globals.css";

const interTight = Inter_Tight({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
  variable: "--font-serif",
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
    "Previa is a policy-controlled transaction risk gate on Stellar. Before any swap or transfer, it checks counterparty risk, evaluates your policy, and enforces the answer on-chain.",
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
      className={`${interTight.variable} ${instrumentSerif.variable} ${jetbrainsMono.variable}`}
    >
      <body className="flex min-h-screen flex-col bg-[var(--bg)] font-sans text-[var(--ink)] antialiased selection:bg-[#caa53d]/30 selection:text-[var(--ink)]">
        <AppHeader />
        <main className="min-w-0 flex-1">{children}</main>
        <AppFooter />
      </body>
    </html>
  );
}
