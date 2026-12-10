"use client";

import { useState } from "react";
import { FileSearch, Plus, Save, Trash2 } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Grid,
  IconButton,
  Input,
  KeyValueEditor,
  ModuleHeader,
  PermissionGate,
  RuleValueInput,
  Select,
  Stack,
  StatCard,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  fromKeyValuePairs,
  toKeyValuePairs,
  type KeyValuePair,
} from "@credigit/web-ui";

import type { BureauProfile, ScoreBand } from "@/lib/domain/types";
import { useCurrentUser, useDb, useRun } from "@/lib/store/hooks";

const bandTones = ["success", "info", "warning", "danger"].map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }));
const n = (v: unknown, fallback = 0) => (typeof v === "number" ? v : fallback);

export function BureauView() {
  const db = useDb();
  const { can } = useCurrentUser();
  const reports = db.bureauReports;
  const success = reports.filter((r) => r.status === "SUCCESS").length;
  const unavailable = reports.filter((r) => r.status !== "SUCCESS").length;
  const manual = reports.filter((r) => r.trigger === "MANUAL").length;

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<FileSearch className="size-6" />}
        eyebrow="Administration"
        title="Credit bureau connector"
        description="Provider profiles, report validity window, score bands and field mappings for the Credit Bureau Check connector."
      />
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Successful inquiries" value={String(success)} tone="success" />
        <StatCard label="Unavailable / pending retry" value={String(unavailable)} tone="warning" />
        <StatCard label="Manual inquiries" value={String(manual)} hint={`${reports.length - manual} automated`} tone="info" />
      </Grid>
      <PermissionGate allowed={can("bureau.configure")}>
        <Stack gap="large">
          {db.config.bureauProfiles.map((p) => (
            <ProfileCard key={`${p.id}-${JSON.stringify(p)}`} profile={p} />
          ))}
        </Stack>
      </PermissionGate>
    </div>
  );
}

function ProfileCard({ profile }: { profile: BureauProfile }) {
  const run = useRun();
  const [p, setP] = useState<BureauProfile>(() => structuredClone(profile));
  const [mappings, setMappings] = useState<KeyValuePair[]>(() => toKeyValuePairs(profile.fieldMappings));
  const set = <K extends keyof BureauProfile>(k: K, v: BureauProfile[K]) => setP((x) => ({ ...x, [k]: v }));
  const updateBand = (i: number, patch: Partial<ScoreBand>) => set("scoreBands", p.scoreBands.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));
  const updateMock = (i: number, patch: Partial<BureauProfile["mockResponses"][number]>) => set("mockResponses", p.mockResponses.map((m, idx) => (idx === i ? { ...m, ...patch } : m)));

  return (
    <Card>
      <CardHeader
        layout="stack"
        actions={
          <Button iconBefore={<Save className="size-4" />} onClick={() => void run("saveBureauProfile", [{ ...p, fieldMappings: fromKeyValuePairs(mappings) }])}>
            Save profile
          </Button>
        }
      >
        <CardTitle>
          {profile.name} {profile.active ? <Badge tone="success">Active</Badge> : <Badge tone="neutral">Standby</Badge>}
        </CardTitle>
        <CardDescription>Profile {profile.id}. Only one profile is active at a time.</CardDescription>
      </CardHeader>
      <CardContent>
        <Stack gap="large">
          {p.simulateOutage && (
            <Alert tone="warning" title="Outage simulation on">
              Inquiries return &quot;Unavailable / Pending Retry&quot; and the bureau rule is Flagged for manual verification.
            </Alert>
          )}
          <Grid columns={{ base: 1, md: 2, xl: 4 }} gap="medium">
            <Field label="Bureau name" htmlFor={`${p.id}-name`}>
              <Input id={`${p.id}-name`} value={p.name} onChange={(e) => set("name", e.target.value)} />
            </Field>
            <Field label="Report validity window" description="An unexpired report is reused instead of a new inquiry">
              <RuleValueInput type="number" integer min={0} unit="days" value={p.validityDays} onChange={(v) => set("validityDays", n(v))} />
            </Field>
            <Field label="Timeout">
              <RuleValueInput type="number" integer min={0} unit="ms" value={p.timeoutMs} onChange={(v) => set("timeoutMs", n(v))} />
            </Field>
            <Field label="Endpoint path" htmlFor={`${p.id}-endpoint`} description="HTTP connector: appended to the deployment's bureau URL. Credentials come from the server environment.">
              <Input id={`${p.id}-endpoint`} value={p.endpointPath ?? ""} onChange={(e) => set("endpointPath", e.target.value || undefined)} />
            </Field>
            <Stack gap="small">
              <Switch label="Active profile" checked={p.active} onCheckedChange={(c) => set("active", c)} />
              <Switch label="Simulate outage (demo)" checked={p.simulateOutage} onCheckedChange={(c) => set("simulateOutage", c)} />
            </Stack>
          </Grid>

          <Grid columns={{ base: 1, xl: 2 }} gap="large">
            <div>
              <h3 className="mb-3 font-display text-subtitle font-bold text-fg">Score bands</h3>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Label</TableHeaderCell>
                    <TableHeaderCell>Min</TableHeaderCell>
                    <TableHeaderCell>Max</TableHeaderCell>
                    <TableHeaderCell>Tone</TableHeaderCell>
                    <TableHeaderCell>
                      <span className="sr-only">Remove</span>
                    </TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {p.scoreBands.map((b, i) => (
                    <TableRow key={i}>
                      <TableCell>
                        <Input aria-label="Band label" size="small" value={b.label} onChange={(e) => updateBand(i, { label: e.target.value })} />
                      </TableCell>
                      <TableCell>
                        <RuleValueInput type="number" size="small" integer label={`${b.label} min score`} value={b.min} onChange={(v) => updateBand(i, { min: n(v) })} />
                      </TableCell>
                      <TableCell>
                        <RuleValueInput type="number" size="small" integer label={`${b.label} max score`} value={b.max} onChange={(v) => updateBand(i, { max: n(v) })} />
                      </TableCell>
                      <TableCell>
                        <Select aria-label="Band tone" size="small" value={b.tone} options={bandTones} onChange={(e) => updateBand(i, { tone: e.target.value as ScoreBand["tone"] })} />
                      </TableCell>
                      <TableCell>
                        <IconButton label={`Remove ${b.label}`} icon={<Trash2 className="size-4" />} variant="text" size="small" onClick={() => set("scoreBands", p.scoreBands.filter((_, idx) => idx !== i))} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Button className="mt-3" size="small" variant="tertiary" iconBefore={<Plus className="size-4" />} onClick={() => set("scoreBands", [...p.scoreBands, { label: "New band", min: 0, max: 0, tone: "info" }])}>
                Add band
              </Button>
            </div>
            <div>
              <h3 className="mb-3 font-display text-subtitle font-bold text-fg">Field mappings</h3>
              <KeyValueEditor label="Request / response field mappings" keyLabel="Bureau field" valueLabel="Application field" value={mappings} onChange={setMappings} />
            </div>
          </Grid>

          <div>
            <h3 className="mb-1 font-display text-subtitle font-bold text-fg">Sandbox responses</h3>
            <p className="mb-3 text-sm text-fg-muted">Demo connector only: fixed bureau responses per primary ID. Other borrowers receive a deterministic simulated report.</p>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Primary ID</TableHeaderCell>
                  <TableHeaderCell>Score</TableHeaderCell>
                  <TableHeaderCell>Defaults</TableHeaderCell>
                  <TableHeaderCell>
                    <span className="sr-only">Remove</span>
                  </TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {p.mockResponses.map((m, i) => (
                  <TableRow key={i}>
                    <TableCell>
                      <Input aria-label="Primary ID" size="small" value={m.primaryId} onChange={(e) => updateMock(i, { primaryId: e.target.value })} />
                    </TableCell>
                    <TableCell>
                      <RuleValueInput type="number" size="small" integer label={`${m.primaryId} score`} value={m.score} onChange={(v) => updateMock(i, { score: n(v) })} />
                    </TableCell>
                    <TableCell>
                      <RuleValueInput type="number" size="small" integer min={0} label={`${m.primaryId} defaults`} value={m.defaults} onChange={(v) => updateMock(i, { defaults: n(v) })} />
                    </TableCell>
                    <TableCell>
                      <IconButton label={`Remove ${m.primaryId}`} icon={<Trash2 className="size-4" />} variant="text" size="small" onClick={() => set("mockResponses", p.mockResponses.filter((_, idx) => idx !== i))} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Button className="mt-3" size="small" variant="tertiary" iconBefore={<Plus className="size-4" />} onClick={() => set("mockResponses", [...p.mockResponses, { primaryId: "", score: 700, defaults: 0 }])}>
              Add sandbox response
            </Button>
          </div>
        </Stack>
      </CardContent>
    </Card>
  );
}
