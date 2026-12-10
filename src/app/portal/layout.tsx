import type { ReactNode } from "react";

import { AppFrame } from "@/components/app-frame";
import { PortalShell } from "@/components/portal/portal-frame";

/** Borrower self-service portal (PRD §2.3): same session and snapshot handling as the staff workspace. */
export default function PortalLayout({ children }: { children: ReactNode }) {
  return <AppFrame Frame={PortalShell}>{children}</AppFrame>;
}
