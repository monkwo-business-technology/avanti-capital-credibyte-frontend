"use client";

import { Palette } from "lucide-react";
import { Alert, BrandSettingsPanel, ModuleHeader, PermissionGate } from "@credigit/web-ui";

import { useCurrentUser } from "@/lib/store/hooks";

export function BrandView() {
  const { can } = useCurrentUser();
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Palette className="size-6" />}
        eyebrow="Administration"
        title="Brand"
        description="Colours, logo and application font are tenant configuration. Changes apply instantly across every screen."
      />
      <PermissionGate allowed={can("brand.manage")}>
        <Alert tone="info" title="Tenant configuration">
          Branding is stored per tenant and applied at runtime — no code changes or redeployments are needed to rebrand the application.
        </Alert>
        <div className="mt-6">
          <BrandSettingsPanel />
        </div>
      </PermissionGate>
    </div>
  );
}
