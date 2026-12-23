"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert, Drawer, EmptyState, Spinner, StatusBadge, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@credigit/web-ui";

import { api, ApiError } from "@/lib/api/client";
import type { Drilldown, DrilldownColumn, DrilldownPage, DrilldownRequest } from "@/lib/domain/drilldown";
import { useCurrentUser, useFormat } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: Drilldown };

/**
 * Side panel listing the records behind one dashboard or report figure. The API checks the page's drill-down
 * permission for the widget and computes the breakdown from the same data as the page, so the total matches the figure
 * that was clicked.
 */
export function DashboardDrilldown({ request, onClose, page = "dashboard" }: { request: DrilldownRequest | null; onClose: () => void; page?: DrilldownPage }) {
  const fmt = useFormat();
  const { can } = useCurrentUser();
  // The outcome belongs to the request it answered; a newer request shows as loading until its own answer arrives.
  const [result, setResult] = useState<{ request: DrilldownRequest; state: State } | null>(null);
  const state: State = request && result?.request === request ? result.state : { status: "loading" };

  useEffect(() => {
    if (!request) return;
    let live = true;
    const done = (next: State) => live && setResult({ request, state: next });
    const query = new URLSearchParams({ key: request.key, ...(request.series ? { series: request.series } : {}) });
    api<Drilldown>(`/reports/${page}/drilldown/${encodeURIComponent(request.widget)}?${query}`)
      .then((data) => done({ status: "ready", data }))
      .catch((e: unknown) => done({ status: "error", message: e instanceof ApiError ? e.message : "The breakdown could not be loaded." }));
    return () => {
      live = false;
    };
  }, [request, page]);

  const data = state.status === "ready" ? state.data : null;
  const cell = (c: DrilldownColumn, v: string | number | null | undefined) => {
    if (v === null || v === undefined || v === "") return "—";
    switch (c.kind) {
      case "money":
        return fmt.money(Number(v));
      case "number":
        return String(v);
      case "date":
        return fmt.date(String(v));
      case "dateTime":
        return fmt.dateTime(String(v));
      case "loanStatus":
        return <StatusBadge status={String(v)} tones={loanStatusTones} label={loanStatusLabels[String(v)]} />;
      default:
        return String(v);
    }
  };
  const numeric = (c: DrilldownColumn) => c.kind === "money" || c.kind === "number";

  return (
    <Drawer
      open={!!request}
      onOpenChange={(open) => !open && onClose()}
      title={data?.title ?? "Breakdown"}
      description={data ? `${data.description} ${data.rows.length} record(s).` : undefined}
      size="xlarge"
    >
      {state.status === "loading" && (
        <div className="flex justify-center py-10">
          <Spinner size="large" label="Loading breakdown" />
        </div>
      )}
      {state.status === "error" && <Alert tone="danger" title="Breakdown unavailable">{state.message}</Alert>}
      {data && data.rows.length === 0 && <EmptyState title="Nothing to show" description="No records make up this figure." />}
      {data && data.rows.length > 0 && (
        <Table stickyHeader>
          <TableHead>
            <TableRow>
              {data.columns.map((c) => (
                <TableHeaderCell key={c.key} numeric={numeric(c)}>
                  {c.label}
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {data.rows.map((r) => (
              <TableRow key={r.id}>
                {data.columns.map((c) => (
                  <TableCell key={c.key} numeric={numeric(c)}>
                    {c.key === "loan" && r.loanId && can("applications.view") ? (
                      <Link className="font-semibold text-link hover:underline" href={`/loans/${r.loanId}`}>
                        {cell(c, r.cells[c.key])}
                      </Link>
                    ) : (
                      cell(c, r.cells[c.key])
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            <TableRow>
              {data.columns.map((c, i) => (
                <TableCell key={c.key} numeric={numeric(c)} className="font-semibold">
                  {i === 0 ? "Total" : c.kind === "money" ? fmt.money(data.totals[c.key] ?? 0) : ""}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
      )}
    </Drawer>
  );
}
