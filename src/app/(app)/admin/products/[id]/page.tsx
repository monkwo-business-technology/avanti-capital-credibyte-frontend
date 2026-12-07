"use client";

import { use } from "react";

import { ProductEditorView } from "@/components/views/admin/product-editor";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <ProductEditorView productId={id} />;
}
