"use client";

import { useMemo, useState } from "react";
import { Pencil, SlidersHorizontal } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Modal,
  ModuleHeader,
  RuleRow,
  RuleValueInput,
  SearchField,
  Stack,
  SubmitButton,
  type RuleSummary,
  type RuleValue,
} from "@credigit/web-ui";

import type { BusinessRule } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRunStrict } from "@/lib/store/hooks";

/** Business rules registry: every limit, rate, toggle and policy the system evaluates. */
export function RulesView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<BusinessRule | null>(null);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rules = db.config.rules.filter((r) => !q || [r.key, r.label, r.description, r.group].some((v) => v.toLowerCase().includes(q)));
    const map = new Map<string, BusinessRule[]>();
    for (const r of rules) map.set(r.group, [...(map.get(r.group) ?? []), r]);
    return [...map.entries()];
  }, [db.config.rules, query]);

  /** A change awaiting a second administrator (CONFIG_CHANGE request) or scheduled for a later business date. */
  const pendingChange = (r: BusinessRule): RuleSummary["pending"] => {
    const req = db.requests.find((q) => q.status === "PENDING" && q.action === "CONFIG_CHANGE" && q.entityId === `rule:${r.key}`);
    if (req) return { value: (req.payload as { value: RuleValue }).value, requestedBy: req.makerName, requestedAt: fmt.dateTime(req.createdAt), href: "/approvals" };
    if (r.scheduled) return { value: r.scheduled.value as RuleValue, requestedBy: r.scheduled.requestedBy, requestedAt: `effective ${fmt.date(r.scheduled.effectiveFrom)}` };
    return undefined;
  };

  const summary = (r: BusinessRule): RuleSummary => ({
    key: r.key,
    label: r.label,
    description: r.description,
    type: r.type,
    value: r.value as RuleValue,
    defaultValue: r.defaultValue as RuleValue,
    unit: r.unit,
    currency: fmt.currencyCode,
    currencySymbol: fmt.currencySymbol,
    options: r.options,
    source: r.source,
    changedBy: r.changedBy,
    changedAt: r.changedAt ? fmt.dateTime(r.changedAt) : undefined,
    pending: pendingChange(r),
  });

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<SlidersHorizontal className="size-6" />}
        eyebrow="Administration"
        title="Business rules"
        description="Nothing is hard-coded: rates, limits, rounding, recognition bases, security and workflow policies are configured here, take effect from their effective date and, when configuration dual control is on, after a second administrator approves. Every change is audited."
        actions={<SearchField label="Search rules" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search rules…" />}
      />
      {groups.length === 0 && <Alert tone="info">No rules match your search.</Alert>}
      {groups.map(([group, rules]) => (
        <Card key={group}>
          <CardHeader>
            <CardTitle>{group}</CardTitle>
          </CardHeader>
          <CardContent>
            {rules.map((r) => (
              <RuleRow
                key={r.key}
                rule={summary(r)}
                showKey={can("rules.manage")}
                formatOptions={{ locale: db.config.settings.locale }}
                actions={
                  can("rules.manage") ? (
                    <Button size="small" variant="tertiary" iconBefore={<Pencil className="size-4" />} onClick={() => setEditing(r)}>
                      Edit
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </CardContent>
        </Card>
      ))}
      {editing && <RuleEditor rule={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RuleEditor({ rule, onClose }: { rule: BusinessRule; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRunStrict();
  const [value, setValue] = useState<RuleValue>(rule.value as RuleValue);
  const [effectiveFrom, setEffectiveFrom] = useState(fmt.businessDate);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={rule.label}
      description={rule.description}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          {rule.defaultValue !== undefined && JSON.stringify(value) !== JSON.stringify(rule.defaultValue) && (
            <Button variant="text" onClick={() => setValue(rule.defaultValue as RuleValue)}>
              Reset to default
            </Button>
          )}
          <SubmitButton
            disabled={!!invalid}
            onClick={async () => {
              try {
                await run("setRule", [rule.key, value as BusinessRule["value"], effectiveFrom > fmt.businessDate ? effectiveFrom : undefined]);
                onClose();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            Save rule
          </SubmitButton>
        </>
      }
    >
      <Stack gap="medium">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Value" description={rule.source ? `Source: ${rule.source}` : undefined}>
          <RuleValueInput
            type={rule.type}
            value={value}
            onChange={setValue}
            min={rule.min}
            max={rule.max}
            unit={rule.unit}
            options={rule.options}
            currency={fmt.currencyCode}
            currencySymbol={fmt.currencySymbol}
            onValidityChange={setInvalid}
          />
        </Field>
        <Field label="Effective from" htmlFor="rule-eff" description="A later date schedules the change; it applies when the business date reaches it.">
          <Input id="rule-eff" type="date" min={fmt.businessDate} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
        </Field>
        {rule.scheduled && (
          <Alert tone="info">
            Scheduled: {JSON.stringify(rule.scheduled.value)} from {fmt.date(rule.scheduled.effectiveFrom)} (requested by {rule.scheduled.requestedBy}). Saving replaces it.
          </Alert>
        )}
        <p className="font-code text-sm text-fg-subtle">{rule.key}</p>
      </Stack>
    </Modal>
  );
}
