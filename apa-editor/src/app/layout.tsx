import type { Metadata } from "next";
import { isCommercialEdition } from "@/lib/edition";
import { AccountPrompt } from "./AccountPrompt";
import "./globals.css";

export const metadata: Metadata = {
  title: "APA Editor",
  description: "Editor academico con formato APA 7 y exportacion a Word.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body>
        {isCommercialEdition() && <AccountPrompt />}
        {children}
      </body>
    </html>
  );
}
