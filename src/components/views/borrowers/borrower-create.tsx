"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { UserPlus } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Chip,
  ChipList,
  Field,
  Form,
  FormActions,
  Grid,
  ModuleHeader,
  PermissionGate,
  RadioGroup,
  SubmitButton,
} from "@credigit/web-ui";

import { requiredDocuments } from "@/lib/domain/commands";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

import { BorrowerFields, emptyBorrowerForm, toBorrowerInput, type BorrowerFormState } from "./borrower-form";

export function BorrowerCreateView() {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const run = useRun();
  const { can } = useCurrentUser();
  const types = db.config.lookups.borrowerTypes.filter((t) => t.status === "ACTIVE");
  const [type, setType] = useState(types[0]?.code ?? "");
  const [form, setForm] = useState<BorrowerFormState>(emptyBorrowerForm);

  const typeItem = types.find((t) => t.code === type);
  const duplicate = form.primaryId.trim() && db.borrowers.find((b) => b.primaryId.toLowerCase() === form.primaryId.trim().toLowerCase());
  const docs = requiredDocuments(db.config, type);

  const submit = async () => {
    const result = await run("createBorrower", [toBorrowerInput(db.config, type, form, fmt)]);
    if (result?.id) router.push(`/borrowers/${result.id}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<UserPlus className="size-6" />} eyebrow="Borrowers" title="Register borrower" description="Capture identity, contact and financial details. Mandatory fields follow the borrower type's configuration; KYC starts as Pending and the risk tier is computed from configured rules." />
      <PermissionGate allowed={can("borrowers.create")}>
        <Grid columns={{ base: 1, lg: 3 }} gap="medium">
          <Card className="lg:col-span-2">
            <CardContent>
              <Form
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <Field label="Borrower type" required>
                  <RadioGroup orientation="horizontal" value={type} onChange={setType} options={types.map((t) => ({ value: t.code, label: t.label }))} />
                </Field>
                <BorrowerFields config={db.config} type={type} form={form} onChange={setForm} fmt={fmt} primaryIdError={duplicate ? "Duplicate identifier" : undefined} />
                {duplicate && (
                  <Alert tone="danger" title="Duplicate identifier">
                    A borrower with this identifier already exists: <Link className="font-semibold text-link underline" href={`/borrowers/${duplicate.id}`}>{duplicate.name} ({duplicate.ref})</Link>.
                  </Alert>
                )}
                <FormActions>
                  <Button as={Link} href="/borrowers" variant="tertiary">
                    Cancel
                  </Button>
                  <SubmitButton type="submit" disabled={!!duplicate}>
                    Register borrower
                  </SubmitButton>
                </FormActions>
              </Form>
            </CardContent>
          </Card>
          <Card variant="filled">
            <CardHeader>
              <CardTitle>KYC documents required</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-3 text-sm text-fg-muted">
                Configured for {typeItem?.label ?? "this borrower type"}. KYC becomes Verified once every required document is verified.
              </p>
              <ChipList>
                {docs.length ? docs.map((d) => <Chip key={d} tone="brand">{fmt.lookup("documentTypes", d)}</Chip>) : <Chip>None configured</Chip>}
              </ChipList>
            </CardContent>
          </Card>
        </Grid>
      </PermissionGate>
    </div>
  );
}
