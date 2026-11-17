import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";
import { isCommercialEdition } from "@/lib/edition";
import { siteUrl } from "@/lib/marketing/pages";
import { AccountPrompt } from "./AccountPrompt";
import { AdsMeasurement } from "./AdsMeasurement";
import { EditorNotices } from "./EditorNotices";
import "./globals.css";

function commercialMetadata(): Metadata {
  const base = siteUrl();
  const title = `${BRAND.name}: APA 7, IEEE y SRS listos para Word`;
  return {
    metadataBase: base ? new URL(base) : undefined,
    title: { default: title, template: `%s · ${BRAND.name}` },
    description: BRAND.description,
    applicationName: BRAND.name,
    icons: { icon: "/brand/icon.svg" },
    openGraph: { type: "website", locale: "es_CO", siteName: BRAND.name, title, description: BRAND.description },
    twitter: { card: "summary_large_image", title, description: BRAND.description },
  };
}

export const metadata: Metadata = isCommercialEdition()
  ? commercialMetadata()
  : { title: "APA Editor", description: "Editor academico con formato APA 7 y exportacion a Word." };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const pixelId = process.env.NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID?.trim();
  return (
    <html lang="es">
      <body>
        {isCommercialEdition() && <AccountPrompt />}
        {isCommercialEdition() && <EditorNotices />}
        {isCommercialEdition() && pixelId && <AdsMeasurement pixelId={pixelId} />}
        {children}
      </body>
    </html>
  );
}
