"use client";

import { useMemo, useState } from "react";
import { ScrollText } from "lucide-react";
import { AuditTrail, Card, CardContent, DataTable, FilterBar, ModuleHeader, SegmentedControl, StatusBadge, type DataTableColumn } from "@credigit/web-ui";

import type { AuditEntry } from "@/lib/domain/types";
import { useDb, useFormat } from "@/lib/store/hooks";

const outcomeTones = { SUCCESS: "success", BLOCKED: "danger" } as const;

export function AuditView() {
  const db = useDb();
  const fmt = useFormat();
  const [view, setView] = useState<"timeline" | "table">("timeline");
  const [search, setSearch] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [outcome, setOutcome] = useState("");
  const [actor, setActor] = useState("");

  const distinct = (pick: (a: AuditEntry) => string) => {
    const counts = new Map<string, number>();
    for (const a of db.audit) counts.set(pick(a), (counts.get(pick(a)) ?? 0) + 1);
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([value, count]) => ({ value, label: value, count }));
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return db.audit.filter(
      (a) =>
        (!entityType || a.entityType === entityType) &&
        (!action || a.action === action) &&
        (!outcome || a.outcome === outcome) &&
        (!actor || a.actorName === actor) &&
        (!q || `${a.summary} ${a.entityLabel ?? ""} ${a.reason ?? ""} ${a.actorName}`.toLowerCase().includes(q)),
    );
  }, [db.audit, search, entityType, action, outcome, actor]);

  const columns: DataTableColumn<AuditEntry>[] = [
    { id: "at", header: "Timestamp", accessor: "at", sortable: true, cell: (a) => fmt.dateTime(a.at), csv: (a) => a.at },
    { id: "actor", header: "Actor", accessor: "actorName", sortable: true, cell: (a) => (<span><span className="font-semibold text-fg">{a.actorName}</span><br /><span className="text-xs text-fg-muted">{a.actorRole}</span></span>), csv: (a) => `${a.actorName} (${a.actorRole})` },
    { id: "action", header: "Action", accessor: "action", sortable: true },
    { id: "entity", header: "Entity", accessor: (a) => `${a.entityType} ${a.entityLabel ?? a.entityId}` },
    { id: "summary", header: "Summary", accessor: "summary" },
    { id: "reason", header: "Reason", accessor: (a) => a.reason ?? "" },
    { id: "changes", header: "Changes", accessor: (a) => (a.changes ?? []).map((c) => `${c.field}: ${c.before ?? "—"} → ${c.after ?? "—"}`).join("; ") },
    { id: "outcome", header: "Outcome", accessor: "outcome", cell: (a) => <StatusBadge status={a.outcome} tones={outcomeTones} /> },
  ];

  const filtersActive = !!(search || entityType || action || outcome || actor);

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<ScrollText className="size-6" />}
        eyebrow="Governance"
        title="Audit trail"
        description="Immutable record of every state change, bureau inquiry, posting and configuration change — including blocked attempts."
        actions={
          <SegmentedControl
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: "timeline", label: "Timeline" },
              { value: "table", label: "Table" },
            ]}
          />
        }
      />
      <FilterBar
        label="Audit filters"
        search={{ value: search, onChange: setSearch, placeholder: "Search summary, reference, reason…" }}
        filters={[
          { id: "entity", label: "Entity", options: distinct((a) => a.entityType), value: entityType, onChange: setEntityType },
          { id: "action", label: "Action", options: distinct((a) => a.action), value: action, onChange: setAction },
          { id: "outcome", label: "Outcome", options: distinct((a) => a.outcome), value: outcome, onChange: setOutcome },
          { id: "actor", label: "Actor", options: distinct((a) => a.actorName), value: actor, onChange: setActor },
        ]}
        onClearAll={
          filtersActive
            ? () => {
                setSearch("");
                setEntityType("");
                setAction("");
                setOutcome("");
                setActor("");
              }
            : undefined
        }
      />
      {view === "timeline" ? (
        <Card>
          <CardContent>
            <AuditTrail
              items={[...rows].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200).map((a) => ({
                id: a.id,
                actor: { name: a.actorName, role: a.actorRole },
                action: a.summary,
                target: a.entityLabel ?? (a.entityId !== "-" ? a.entityId : undefined),
                type: a.outcome === "BLOCKED" ? "Blocked" : a.entityType,
                timestamp: a.at,
                changes: a.changes?.map((c) => ({ field: c.field, before: c.before, after: c.after })),
                note: a.reason ? `Reason: ${a.reason}` : undefined,
                tone: a.outcome === "BLOCKED" ? "danger" : undefined,
              }))}
              formatTimestamp={(d) => fmt.dateTime(d.toISOString())}
              emptyMessage="No audit entries match the filters."
            />
            {rows.length > 200 && <p className="mt-4 text-sm text-fg-muted">Showing the latest 200 of {rows.length} entries. Use the table view to export all.</p>}
          </CardContent>
        </Card>
      ) : (
        <DataTable
          label="Audit entries"
          columns={columns}
          data={rows}
          getRowId={(a) => a.id}
          defaultSort={{ id: "at", direction: "desc" }}
          exportFilename="audit-trail.csv"
          defaultPageSize={25}
        />
      )}
    </div>
  );
}
