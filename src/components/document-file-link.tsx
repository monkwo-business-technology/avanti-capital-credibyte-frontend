"use client";

import { Download } from "lucide-react";
import { Button, useToast } from "@credigit/web-ui";

import { downloadDocument, type DocumentTarget } from "@/lib/api/documents";
import type { BorrowerDocument } from "@/lib/domain/types";

/** Download button for a document whose file is stored (documents recorded before file storage have none). */
export function DocumentFileLink({ target, ownerId, doc }: { target: DocumentTarget; ownerId: string; doc: BorrowerDocument }) {
  const { toast } = useToast();
  if (!doc.storageKey) return null;
  return (
    <Button
      size="small"
      variant="text"
      iconBefore={<Download className="size-4" />}
      onClick={() => void downloadDocument(target, ownerId, doc).catch((e: unknown) => toast({ title: "Download failed", description: e instanceof Error ? e.message : String(e), tone: "danger" }))}
    >
      Download
    </Button>
  );
}
