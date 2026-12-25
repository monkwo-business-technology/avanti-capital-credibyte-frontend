"use client";

import { useMemo, useState } from "react";
import { BookOpen, Download } from "lucide-react";
import {
  Accordion,
  AccordionItem,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Field,
  Grid,
  ModuleHeader,
  SearchField,
  SegmentedControl,
  Select,
  Steps,
  SubmitButton,
} from "@credigit/web-ui";

import { byChapter, filterTopics } from "@/lib/manual/select";
import { manualTopics } from "@/lib/manual/topics";
import { manualChapters, type ManualChapterId, type ManualTopic } from "@/lib/manual/types";
import type { Role } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";

const ALL = "all";
const topicById = new Map(manualTopics.map((t) => [t.id, t]));

/**
 * User manual: how-to tutorials filtered by role, chapter and search, grouped by chapter or by role, with a PDF of
 * the selected role's manual. Only signed-in users with "help.manual.view" reach it; a role's tutorials follow the
 * live role configuration. In the borrower portal (`portal`) it shows the signed-in borrower's role only.
 */
export function UserManualView({ portal = false }: { portal?: boolean }) {
  const db = useDb();
  const fmt = useFormat();
  const { user, role: myRole, can } = useCurrentUser();
  const roles = useMemo(() => db.roles.filter((r) => r.status === "ACTIVE" && (!portal || r.id === user?.roleId)), [db.roles, portal, user?.roleId]);
  const [roleId, setRoleId] = useState<string>(myRole?.id ?? ALL);
  const [chapter, setChapter] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<"chapter" | "role">("chapter");

  if (!can("help.manual.view")) return <EmptyState title="No access" description="Reading the user manual needs the “Read the user manual” permission. Ask your administrator." />;

  const role: Role | undefined = portal ? myRole : roles.find((r) => r.id === roleId);
  const chapterId = chapter === ALL ? undefined : (chapter as ManualChapterId);
  const visible = filterTopics(manualTopics, { role, chapter: chapterId, query });
  const byRole = !portal && groupBy === "role" && !role;
  const audienceLabel = role?.name ?? "All roles";

  const downloadPdf = async () => {
    // Loaded on demand: the PDF library is only needed when someone downloads.
    const { buildManualPdf, manualPdfFileName } = await import("@/lib/manual/pdf");
    const doc = buildManualPdf({
      institution: db.config.settings.institutionName,
      audienceLabel,
      generatedOn: fmt.date(fmt.businessDate),
      topics: filterTopics(manualTopics, { role }),
    });
    doc.save(manualPdfFileName(audienceLabel));
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<BookOpen className="size-6" />}
        eyebrow="Help"
        title="User manual"
        description={
          portal
            ? "Step-by-step guides for everything you can do in the self-service portal."
            : "Step-by-step guides for every task, filtered to what each role may do. Pick your role, search, or browse by chapter."
        }
        actions={
          <SubmitButton variant="tertiary" iconBefore={<Download className="size-4" />} onClick={downloadPdf}>
            {`Download PDF (${audienceLabel})`}
          </SubmitButton>
        }
      />

      <Card>
        <CardContent>
          <Grid columns={{ base: 1, md: portal ? 2 : 4 }} gap="medium">
            <Field label="Search">
              <SearchField label="Search the manual" value={query} onValueChange={setQuery} clearable placeholder="e.g. repayment, reminder, KYC" />
            </Field>
            {!portal && (
              <Field label="Role">
                <Select value={roleId} onChange={(e) => setRoleId(e.target.value)} options={[{ value: ALL, label: "All roles" }, ...roles.map((r) => ({ value: r.id, label: r.id === myRole?.id ? `${r.name} (your role)` : r.name }))]} />
              </Field>
            )}
            <Field label="Chapter">
              <Select value={chapter} onChange={(e) => setChapter(e.target.value)} options={[{ value: ALL, label: "All chapters" }, ...manualChapters.map((c) => ({ value: c.id, label: c.label }))]} />
            </Field>
            {!portal && (
              <Field label="Group by" description={role ? "Grouping by role needs “All roles”." : undefined}>
                <SegmentedControl
                  label="Group by"
                  value={byRole ? "role" : "chapter"}
                  onChange={(v) => setGroupBy(v as "chapter" | "role")}
                  disabled={!!role}
                  options={[
                    { value: "chapter", label: "Chapter" },
                    { value: "role", label: "Role" },
                  ]}
                />
              </Field>
            )}
          </Grid>
          <p className="mt-3 text-sm text-fg-muted">
            {visible.length} tutorial{visible.length === 1 ? "" : "s"}
            {role ? ` for ${role.name}` : ""}
            {query ? ` matching “${query}”` : ""}.
          </p>
        </CardContent>
      </Card>

      {visible.length === 0 ? (
        <EmptyState title="No tutorials found" description="Try other words, another chapter or “All roles”." />
      ) : byRole ? (
        roles.map((r) => {
          const topics = filterTopics(visible, { role: r });
          return topics.length ? <TopicGroup key={r.id} title={r.name} description={r.description} topics={topics} keyPrefix={r.id} showChapter /> : null;
        })
      ) : (
        byChapter(visible).map((g) => <TopicGroup key={g.chapter.id} title={g.chapter.label} topics={g.topics} keyPrefix={g.chapter.id} />)
      )}
    </div>
  );
}

function TopicGroup({ title, description, topics, keyPrefix, showChapter = false }: { title: string; description?: string; topics: ManualTopic[]; keyPrefix: string; showChapter?: boolean }) {
  const chapterLabel = (id: ManualChapterId) => manualChapters.find((c) => c.id === id)?.label ?? id;
  return (
    <Card>
      <CardHeader layout="stack">
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>
        <Accordion type="multiple" variant="plain">
          {topics.map((t) => (
            <AccordionItem
              key={t.id}
              value={`${keyPrefix}:${t.id}`}
              id={t.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {t.title}
                  {showChapter && <Badge tone="neutral">{chapterLabel(t.chapter)}</Badge>}
                </span>
              }
            >
              <TopicBody topic={t} />
            </AccordionItem>
          ))}
        </Accordion>
      </CardContent>
    </Card>
  );
}

function TopicBody({ topic }: { topic: ManualTopic }) {
  const related = (topic.related ?? []).map((id) => topicById.get(id)).filter((t): t is ManualTopic => !!t);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-fg">{topic.summary}</p>
      <p className="text-sm text-fg-muted">
        <span className="font-semibold text-fg">Where:</span> {topic.where}
      </p>
      <Steps items={topic.steps.map((s, i) => ({ title: s, meta: `Step ${i + 1}` }))} />
      {topic.tips?.length ? (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-semibold text-fg">Good to know</p>
          <ul className="list-disc pl-5 text-sm text-fg-muted">
            {topic.tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {related.length ? (
        <p className="text-sm text-fg-muted">
          <span className="font-semibold text-fg">Related:</span> {related.map((t) => t.title).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
