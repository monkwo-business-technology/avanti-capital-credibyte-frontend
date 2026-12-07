"use client";

import { use } from "react";

import { BorrowerDetailView } from "@/components/views/borrowers/borrower-detail";

export default function BorrowerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <BorrowerDetailView id={id} />;
}
