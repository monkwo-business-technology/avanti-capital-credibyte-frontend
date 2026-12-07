"use client";

import { use } from "react";

import { InvestmentDetailView } from "@/components/views/treasury/investment-detail";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <InvestmentDetailView id={id} />;
}
