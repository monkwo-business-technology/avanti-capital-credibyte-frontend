"use client";

import { useState } from "react";
import { Pencil, ShieldOff, UserPlus } from "lucide-react";
import { Button, Checkbox, ConfirmDialog, DataTable, Field, Grid, Input, Modal, Select, StatusBadge, SubmitButton, useToast, type DataTableColumn } from "@credigit/web-ui";

import { resetUserMfa } from "@/lib/api/auth";
import { api } from "@/lib/api/client";
import type { UserInput, UserStatus } from "@/lib/domain/identity";
import type { User } from "@/lib/domain/types";
import { dbStore } from "@/lib/store/store";
import { useCurrentUser, useDb, useRunStrict } from "@/lib/store/hooks";

const statusTones = { ACTIVE: "success", SUSPENDED: "warning", INACTIVE: "neutral" } as const;
const providers = [
  { value: "LOCAL", label: "Email and password" },
  { value: "MICROSOFT", label: "Microsoft (SSO)" },
] as const;
type Provider = (typeof providers)[number]["value"];

/** User accounts (PRD 1.1.1): create, edit, and activate / suspend / deactivate with a reason. */
export function UsersPanel() {
  const db = useDb();
  const { user: me, can } = useCurrentUser();
  const strict = useRunStrict();
  const manage = can("users.manage");
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const [statusChange, setStatusChange] = useState<{ user: User; status: UserStatus } | null>(null);
  const [mfaReset, setMfaReset] = useState<User | null>(null);
  const { toast } = useToast();

  const columns: DataTableColumn<User>[] = [
    { id: "name", header: "Name", accessor: "name", sortable: true, cell: (u) => <span className="font-semibold text-fg">{u.name}</span> },
    { id: "email", header: "Email", accessor: "email" },
    { id: "role", header: "Role", accessor: (u) => db.roles.find((r) => r.id === u.roleId)?.name ?? u.roleId, sortable: true },
    { id: "borrower", header: "Borrower", accessor: (u) => (u.borrowerId ? (db.borrowers.find((b) => b.id === u.borrowerId)?.name ?? u.borrowerId) : "—") },
    { id: "status", header: "Status", accessor: "status", cell: (u) => <StatusBadge status={u.status} tones={statusTones} /> },
    ...(manage
      ? [
          {
            id: "actions",
            header: "Actions",
            accessor: () => "",
            cell: (u: User) =>
              u.id === me?.id ? (
                <span className="text-sm text-fg-subtle">You</span>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="small" variant="tertiary" iconBefore={<Pencil className="size-4" />} onClick={() => setEditing(u)}>
                    Edit
                  </Button>
                  {(["ACTIVE", "SUSPENDED", "INACTIVE"] as const)
                    .filter((s) => s !== u.status)
                    .map((s) => (
                      <Button key={s} size="small" variant="text" onClick={() => setStatusChange({ user: u, status: s })}>
                        {s === "ACTIVE" ? "Activate" : s === "SUSPENDED" ? "Suspend" : "Deactivate"}
                      </Button>
                    ))}
                  {(u.authProviders ?? ["LOCAL"]).includes("LOCAL") && (
                    <Button size="small" variant="text" iconBefore={<ShieldOff className="size-4" />} onClick={() => setMfaReset(u)}>
                      Reset two-factor
                    </Button>
                  )}
                </div>
              ),
          } satisfies DataTableColumn<User>,
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-4">
      {manage && (
        <div className="flex justify-end">
          <Button iconBefore={<UserPlus className="size-4" />} onClick={() => setEditing("new")}>
            New user
          </Button>
        </div>
      )}
      <DataTable label="Users" columns={columns} data={db.users} getRowId={(u) => u.id} searchable filters={[{ id: "role", label: "Role", columnId: "role" }]} exportFilename="users.csv" />
      {editing && <UserDialog user={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!statusChange}
        onOpenChange={(o) => !o && setStatusChange(null)}
        title={statusChange ? `${statusChange.status === "ACTIVE" ? "Activate" : statusChange.status === "SUSPENDED" ? "Suspend" : "Deactivate"} ${statusChange.user.name}` : ""}
        description={statusChange?.status === "ACTIVE" ? "The user can sign in again with their current credentials." : "The user is signed out of the API immediately and can no longer sign in."}
        tone={statusChange?.status === "ACTIVE" ? undefined : "danger"}
        reason="required"
        minReasonLength={db.config.settings.minReasonLength}
        reasonDescription="Kept in the audit trail."
        confirmLabel="Confirm"
        onConfirm={async (reason) => {
          if (!statusChange) return;
          await strict("setUserStatus", [statusChange.user.id, statusChange.status, reason]);
          setStatusChange(null);
        }}
      />
      <ConfirmDialog
        open={!!mfaReset}
        onOpenChange={(o) => !o && setMfaReset(null)}
        title={mfaReset ? `Reset two-factor for ${mfaReset.name}` : ""}
        description="Removes the user's authenticator and recovery codes. If two-factor authentication is required, they set it up again at their next sign-in. Do this only after verifying the user's identity."
        tone="danger"
        reason="required"
        minReasonLength={db.config.settings.minReasonLength}
        reasonDescription="Kept in the audit trail."
        confirmLabel="Reset two-factor"
        onConfirm={async (reason) => {
          if (!mfaReset) return;
          const res = await resetUserMfa(mfaReset.id, reason);
          toast({ title: "Done", description: res.message ?? `Two-factor authentication was reset for ${mfaReset.name}.`, tone: "success" });
          setMfaReset(null);
          await dbStore.refresh();
        }}
      />
    </div>
  );
}

/** Create / edit dialog; `initial` pre-fills a new account (e.g. borrower portal access from the borrower page). */
export function UserDialog({ user, initial, onClose }: { user?: User; initial?: Partial<Pick<User, "name" | "email" | "phone" | "roleId" | "borrowerId">>; onClose: () => void }) {
  const db = useDb();
  const strict = useRunStrict();
  const [form, setForm] = useState({
    name: user?.name ?? initial?.name ?? "",
    email: user?.email ?? initial?.email ?? "",
    phone: user?.phone ?? initial?.phone ?? "",
    roleId: user?.roleId ?? initial?.roleId ?? "",
    borrowerId: user?.borrowerId ?? initial?.borrowerId ?? "",
    authProviders: (user?.authProviders ?? ["LOCAL"]) as Provider[],
  });
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [error, setError] = useState<string>();
  const set = (k: "name" | "email" | "phone" | "roleId" | "borrowerId") => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggle = (p: Provider, on: boolean) => setForm((f) => ({ ...f, authProviders: on ? [...f.authProviders.filter((x) => x !== p), p] : f.authProviders.filter((x) => x !== p) }));
  const needsPassword = !user && form.authProviders.includes("LOCAL");

  const save = async () => {
    const input: UserInput = { name: form.name, email: form.email, phone: form.phone || undefined, roleId: form.roleId, authProviders: form.authProviders, borrowerId: form.borrowerId || undefined, alias: user?.alias };
    try {
      if (user) await strict("updateUser", [user.id, input]);
      else {
        // The API creates the account and its temporary credential together (POST /users).
        await api("/users", { body: { user: input, temporaryPassword: temporaryPassword || undefined } });
        await dbStore.refresh();
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={user ? `Edit ${user.name}` : "New user"}
      description="Roles come from configuration. Borrower self-service accounts are linked to their borrower record."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={save}>{user ? "Save changes" : "Create user"}</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Grid columns={{ base: 1, sm: 2 }} gap="medium">
          <Field label="Full name" required>
            <Input value={form.name} onChange={set("name")} autoComplete="off" />
          </Field>
          <Field label="Email" required>
            <Input type="email" value={form.email} onChange={set("email")} autoComplete="off" />
          </Field>
          <Field label="Phone" optional>
            <Input type="tel" value={form.phone} onChange={set("phone")} />
          </Field>
          <Field label="Role" required>
            <Select placeholder="Select a role" value={form.roleId} onChange={set("roleId")} options={db.roles.filter((r) => r.status === "ACTIVE").map((r) => ({ value: r.id, label: r.name }))} />
          </Field>
        </Grid>
        <Field label="Linked borrower" optional description="Only for borrower self-service accounts.">
          <Select value={form.borrowerId} onChange={set("borrowerId")} options={[{ value: "", label: "None (staff user)" }, ...db.borrowers.map((b) => ({ value: b.id, label: `${b.name} (${b.ref})` }))]} />
        </Field>
        <Field label="Sign-in methods" required>
          <div className="flex flex-wrap gap-4">
            {providers.map((p) => (
              <Checkbox key={p.value} label={p.label} checked={form.authProviders.includes(p.value)} onChange={(e) => toggle(p.value, e.target.checked)} />
            ))}
          </div>
        </Field>
        {needsPassword && (
          <Field label="Temporary password" required description="The user must change it at first sign-in. It must meet the configured password policy.">
            <Input type="password" value={temporaryPassword} onChange={(e) => setTemporaryPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}
