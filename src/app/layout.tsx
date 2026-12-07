import type { Metadata } from "next";
import type { ReactNode } from "react";
import { brandBootScript, brandStorageKey } from "@credigit/web-ui";

import tenant from "@/config/tenant.json";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: tenant.productName, template: `%s · ${tenant.productName}` },
  description: tenant.tagline,
  icons: { icon: tenant.brand.logos.symbol },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: brandBootScript(brandStorageKey(tenant.id)) }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
