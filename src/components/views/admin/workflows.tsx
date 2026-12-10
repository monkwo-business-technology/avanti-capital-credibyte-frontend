"use client";

import { useState } from "react";
import { Pencil, Workflow } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Input,
  Modal,
  ModuleHeader,
  Stack,
  SubmitButton,
  Switch,
  Textarea,
  WorkflowDiagram,
  WorkflowStepEditor,
  type WorkflowStep,
} from "@credigit/web-ui";

import type { WorkflowDefinition } from "@/lib/domain/types";
import { eligibleApprovers, MIN_DISTINCT_APPROVERS } from "@/lib/domain/identity";
import { validateWorkflow } from "@/lib/domain/workflow";
import { useCurrentUser, useDb, useFormat, useRun, useRunStrict } from "@/lib/store/hooks";

/** Approval workflow definitions: steps, approver roles, co-signing, SLAs and amount conditions. */
export function WorkflowsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const run = useRun();
  const [editing, setEditing] = useState<WorkflowDefinition | null>(null);
  const roleOptions = db.roles.filter((r) => r.status === "ACTIVE").map((r) => ({ value: r.id, label: r.name }));
  const manage = can("workflows.manage");

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Workflow className="size-6" />}
        eyebrow="Administration"
        title="Approval workflows"
        description="Every operation that needs approval is routed through its workflow. Steps whose condition is false are skipped; running requests keep the version they started with."
      />
      {db.config.workflows
        .filter((w) => w.enabled && w.action === "CONFIG_CHANGE")
        .map((w) => ({ w, count: eligibleApprovers(db, w.action).length }))
        .filter(({ count }) => count < MIN_DISTINCT_APPROVERS)
        .map(({ w, count }) => (
          <Alert key={w.id} tone="warning" title={`${w.name}: not enough approvers`}>
            {`Only ${count} active user(s) hold an approver role of this workflow; at least ${MIN_DISTINCT_APPROVERS} are needed so changes can be approved by a second person. Add an approver or changes will stay pending.`}
          </Alert>
        ))}
      <Alert tone="info" title="Conditions">
        {`Write conditions such as "amount > 500000" (amounts in major currency units, ${fmt.currencyCode}), "tenure >= 12" or "tenorMonths > 6"; combine with "and" / "or".`}
      </Alert>
      <Stack gap="medium">
        {db.config.workflows.map((w) => (
          <Card key={w.id}>
            <CardHeader
              layout="stack"
              actions={
                <div className="flex items-center gap-3">
                  <Switch label="Enabled" checked={w.enabled} disabled={!manage} onCheckedChange={(c) => void run("setWorkflowEnabled", [w.action, c])} />
                  {manage && (
                    <Button size="small" variant="tertiary" iconBefore={<Pencil className="size-4" />} onClick={() => setEditing(structuredClone(w))}>
                      Edit
                    </Button>
                  )}
                </div>
              }
            >
              <CardTitle>{w.name}</CardTitle>
              <CardDescription>{`${w.description} · version ${w.version}${w.updatedAt ? ` · updated ${fmt.dateTime(w.updatedAt)}` : ""}`}</CardDescription>
            </CardHeader>
            <CardContent>
              <WorkflowDiagram steps={w.steps as WorkflowStep[]} roleOptions={roleOptions} label={`${w.name} steps`} />
            </CardContent>
          </Card>
        ))}
      </Stack>
      {editing && <WorkflowEditor def={editing} roleOptions={roleOptions} onClose={() => setEditing(null)} />}
    </div>
  );
}

function WorkflowEditor({ def, roleOptions, onClose }: { def: WorkflowDefinition; roleOptions: { value: string; label: string }[]; onClose: () => void }) {
  const db = useDb();
  const run = useRunStrict();
  const [draft, setDraft] = useState(def);
  const [error, setError] = useState<string | null>(null);
  const problems = validateWorkflow(draft, db.roles.map((r) => r.id));
  return (
    <Modal
      open
      size="large"
      onOpenChange={(o) => !o && onClose()}
      title={`Edit "${def.name}"`}
      description="Saving creates a new version; requests already in progress keep their steps."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton
            disabled={problems.length > 0}
            onClick={async () => {
              try {
                await run("saveWorkflow", [draft]);
                onClose();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            Save workflow
          </SubmitButton>
        </>
      }
    >
      <Stack gap="medium">
        {error && <Alert tone="danger">{error}</Alert>}
        {problems.length > 0 && <Alert tone="warning" title="Fix before saving">{problems.join(" ")}</Alert>}
        <Field label="Name" required>
          <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <Field label="Description" optional>
          <Textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </Field>
        <WorkflowStepEditor
          steps={draft.steps as WorkflowStep[]}
          onChange={(steps) => setDraft({ ...draft, steps: steps.map((s) => ({ ...s, condition: s.condition?.trim() ? s.condition : undefined })) })}
          roleOptions={roleOptions}
          createStep={() => ({ id: `step_${Date.now().toString(36)}`, name: "", approverRoles: [], mode: "any", slaHours: 0 })}
        />
        <WorkflowDiagram steps={draft.steps as WorkflowStep[]} roleOptions={roleOptions} label="Preview" />
      </Stack>
    </Modal>
  );
}
