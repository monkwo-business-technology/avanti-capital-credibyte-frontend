"use client";

import { useMemo, useState } from "react";
import { KeyRound, Save } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  ModuleHeader,
  PermissionGate,
  PermissionMatrix,
  RuleValueInput,
  StatusBadge,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  diffRoleGrants,
  type DataTableColumn,
  type PermissionGrants,
} from "@credigit/web-ui";

import { permissionModules, permissions } from "@/lib/domain/permissions";
import type { Role, User } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

const SYSADMIN_ROLE = "role_sysadmin";

export function RolesView() {
  const { can } = useCurrentUser();
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<KeyRound className="size-6" />}
        eyebrow="Administration"
        title="Roles, permissions & limits"
        description="Every action is guarded by a named permission. Roles, grants and approval authority limits are configuration."
      />
      <PermissionGate allowed={can("roles.manage")}>
        <Tabs
          label="Access control"
          items={[
            { id: "limits", label: "Roles & approval limits", content: <LimitsTab /> },
            { id: "matrix", label: "Permission matrix", content: <MatrixTab /> },
            { id: "users", label: "Users", content: <UsersTab /> },
          ]}
        />
      </PermissionGate>
    </div>
  );
}

function LimitsTab() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const [drafts, setDrafts] = useState<Record<string, Role>>({});
  const roleOf = (r: Role) => drafts[r.id] ?? r;
  const update = (r: Role, patch: Partial<Role>) => setDrafts((d) => ({ ...d, [r.id]: { ...roleOf(r), ...patch } }));

  return (
    <Card>
      <CardHeader layout="stack">
        <CardTitle>Approval authority</CardTitle>
        <CardDescription>The maximum principal each role may approve. Approvals above the limit are blocked and logged.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Role</TableHeaderCell>
              <TableHeaderCell>Approval authority</TableHeaderCell>
              <TableHeaderCell>Limit</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr-only">Save</span>
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {db.roles.map((base) => {
              const r = roleOf(base);
              const dirty = !!drafts[base.id] && JSON.stringify(drafts[base.id]) !== JSON.stringify(base);
              return (
                <TableRow key={base.id}>
                  <TableCell>
                    <div className="font-semibold text-fg">{r.name}</div>
                    <div className="text-sm text-fg-muted">{r.description}</div>
                    <div className="text-xs text-fg-subtle">{r.permissions.length} permissions</div>
                  </TableCell>
                  <TableCell>
                    <Switch label="Can approve" checked={r.approvalLimit !== null} onCheckedChange={(c) => update(base, { approvalLimit: c ? (base.approvalLimit ?? 0) : null })} />
                  </TableCell>
                  <TableCell>
                    {r.approvalLimit === null ? (
                      <span className="text-fg-muted">No approval authority</span>
                    ) : (
                      <RuleValueInput
                        type="money"
                        size="small"
                        label={`${r.name} approval limit`}
                        currency={fmt.currencyCode}
                        currencySymbol={fmt.currencySymbol}
                        value={fmt.major(r.approvalLimit)}
                        onChange={(v) => update(base, { approvalLimit: typeof v === "number" ? fmt.toMinor(v) : 0 })}
                      />
                    )}
                  </TableCell>
                  <TableCell>
                    <Switch label={r.status === "ACTIVE" ? "Active" : "Inactive"} checked={r.status === "ACTIVE"} disabled={base.id === SYSADMIN_ROLE} onCheckedChange={(c) => update(base, { status: c ? "ACTIVE" : "INACTIVE" })} />
                  </TableCell>
                  <TableCell>
                    <Button
                      size="small"
                      variant={dirty ? "primary" : "tertiary"}
                      disabled={!dirty}
                      iconBefore={<Save className="size-4" />}
                      onClick={async () => {
                        if (await run("saveRole", [r]))
                          setDrafts((d) => {
                            const next = { ...d };
                            delete next[base.id];
                            return next;
                          });
                      }}
                    >
                      Save
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function MatrixTab() {
  const db = useDb();
  const run = useRun();
  const initial = useMemo<PermissionGrants>(() => Object.fromEntries(db.roles.map((r) => [r.id, r.permissions])), [db.roles]);
  const [grants, setGrants] = useState<PermissionGrants>(initial);
  const changed = diffRoleGrants(initial, grants);
  const changedIds = Object.keys(changed);

  const saveAll = async () => {
    for (const id of changedIds) {
      const role = db.roles.find((r) => r.id === id);
      if (role) await run("saveRole", [{ ...role, permissions: [...(grants[id] ?? [])] }]);
    }
  };

  return (
    <PermissionMatrix
      label="Role permissions"
      permissions={permissions.map((p) => ({ key: p.key, label: p.label, module: p.module, level: p.level, sensitive: "sensitive" in p ? p.sensitive : undefined }))}
      modules={permissionModules}
      roles={db.roles.map((r) => ({ id: r.id, label: r.name, description: r.description, grantsAll: r.id === SYSADMIN_ROLE }))}
      grants={grants}
      initialGrants={initial}
      onGrantsChange={(next) => setGrants(next)}
      maxHeight={640}
      actions={
        <Button size="small" iconBefore={<Save className="size-4" />} disabled={changedIds.length === 0} onClick={saveAll}>
          Save changes
        </Button>
      }
    />
  );
}

function UsersTab() {
  const db = useDb();
  const columns: DataTableColumn<User>[] = [
    { id: "name", header: "Name", accessor: "name", sortable: true, cell: (u) => <span className="font-semibold text-fg">{u.name}</span> },
    { id: "email", header: "Email", accessor: "email" },
    { id: "role", header: "Role", accessor: (u) => db.roles.find((r) => r.id === u.roleId)?.name ?? u.roleId, sortable: true },
    { id: "status", header: "Status", accessor: "status", cell: (u) => <StatusBadge status={u.status} tones={{ ACTIVE: "success", SUSPENDED: "warning", INACTIVE: "neutral" }} /> },
  ];
  return <DataTable label="Users" columns={columns} data={db.users} getRowId={(u) => u.id} searchable filters={[{ id: "role", label: "Role", columnId: "role" }]} exportFilename="users.csv" />;
}
