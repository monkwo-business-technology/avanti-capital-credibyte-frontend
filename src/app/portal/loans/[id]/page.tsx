"use client";

import { use } from "react";

import { PortalLoan } from "@/components/portal/portal-views";

export default function PortalLoanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <PortalLoan id={id} />;
}
