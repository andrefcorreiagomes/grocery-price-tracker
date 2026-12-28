import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import ReportProblem from "@/components/ReportProblem";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Each page gives its own title; the start page and any without one get the first.
  title: { default: "Poupa Fácil - preços de supermercado comparados", template: "%s — Poupa Fácil" },
  // Names no store: this text is fixed when the site is built, while the stores
  // shown can change (src/lib/hidden-stores.ts).
  description: "Preços de supermercados portugueses, recolhidos todos os dias e comparados ao quilo e ao litro.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-PT" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        {children}
        {/* On every page: how the prices are collected and compared (4 November
            2026), and a way to tell us of any problem (28 December 2026). */}
        <footer className="site-footer">
          <Link href="/como-comparamos">Como comparamos</Link>
          <ReportProblem />
        </footer>
      </body>
    </html>
  );
}
