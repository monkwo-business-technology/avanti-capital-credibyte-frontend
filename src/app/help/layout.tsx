import type { ReactNode } from "react";

import { AppFrame } from "@/components/app-frame";
import { ManualShell } from "@/components/help/manual-shell";

/** User manual: signed-in users only (AppFrame), in its own frame without the application menu. */
export default function HelpLayout({ children }: { children: ReactNode }) {
  return <AppFrame Frame={ManualShell}>{children}</AppFrame>;
}
