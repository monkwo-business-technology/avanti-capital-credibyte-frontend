"use client";

import { use } from "react";

import { LoanDetailView } from "@/components/views/loans/loan-detail";

export default function LoanDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <LoanDetailView id={id} />;
}
