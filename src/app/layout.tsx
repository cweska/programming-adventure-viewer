import type { Metadata } from "next";
import { Fraunces, IBM_Plex_Mono } from "next/font/google";
import Link from "next/link";
import { AccountBar } from "../components/cloud/AccountBar";
import { ClaimGate } from "../components/cloud/ClaimGate";
import { publishedUnits } from "../lib/course/registry";
import { campaignOutline } from "../lib/lesson/modules";
import "./globals.css";
import "./course.css";
import "./course-exercise.css";

const display = Fraunces({
  subsets: ["latin"],
  variable: "--font-display",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Emberkeep Lesson Theater",
  description: "A dungeon lesson theater for Python.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Outlines only (ids, titles, part ids): small enough for every page. The sign-in reads this browser's saves
  // with them, and the lessons themselves stay on the pages that show them.
  const campaign = campaignOutline();
  const units = publishedUnits().map(({ id, order, title }) => ({ id, order, title }));
  return (
    <html lang="en">
      <body className={`${display.variable} ${mono.variable}`}>
        <header className="site-header">
          <p className="wordmark">Emberkeep</p>
          <nav className="site-nav" aria-label="Site">
            <Link href="/">Play</Link>
            <Link href="/intro-python">Intro to Python</Link>
            <Link href="/author">Author</Link>
            <Link href="/classroom">Classroom</Link>
          </nav>
        </header>
        <AccountBar campaign={campaign} units={units} />
        <ClaimGate>{children}</ClaimGate>
      </body>
    </html>
  );
}
