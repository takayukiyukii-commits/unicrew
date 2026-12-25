import type { Metadata } from "next";
import "./globals.css";
import { BootMarker } from "@/components/BootMarker";
import { OldWebkitNotice } from "@/components/OldWebkitNotice";
import { OutsideLinks } from "@/components/OutsideLinks";
import { WindowButtons } from "@/components/WindowButtons";

export const metadata: Metadata = {
  title: "UNICREW - あなた専属のAIチームを、5分で。",
  description:
    "Claude / Codex / スキル / MCP をターミナルなしで使える AI デスクトップアプリ。複数の AI に仕事を分けて依頼できる。完全無料。",
  applicationName: "UNICREW",
  authors: [{ name: "uniLinks / ZUBOLAND" }],
  openGraph: {
    title: "UNICREW - あなた専属のAIチームを、5分で。",
    description:
      "Claude / Codex / スキル / MCP をターミナルなしで使える AI デスクトップアプリ。完全無料。",
    siteName: "UNICREW",
    type: "website",
    locale: "ja_JP",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // 見張りが <html> に data-unicrew-old-webkit を付けるため（lib/old-webkit-guard.ts）
    <html lang="en" suppressHydrationWarning>
      <body className="h-screen overflow-hidden">
        {/* 古い WebKit で黙って壊れないための見張りと案内（理由は lib/old-webkit-guard.ts） */}
        <OldWebkitNotice />
        <BootMarker />
        <OutsideLinks />
        {/* OS の題名の行を出さない窓（Windows のメイン窓）でだけ、右上に窓のボタンを出す */}
        <WindowButtons />
        {children}
      </body>
    </html>
  );
}
