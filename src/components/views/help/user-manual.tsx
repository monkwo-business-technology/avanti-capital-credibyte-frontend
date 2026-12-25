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
  TableOfContents,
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
 * live role configuration. Borrower sign-ins see their own (self-service) role only. A side menu lists the chapters,
 * or the roles when grouped by role, and highlights the one in view.
 */
export function UserManualView() {
  const db = useDb();
  const fmt = useFormat();
  const { user, role: myRole, can } = useCurrentUser();
  const portal = !!user?.borrowerId;
  const roles = useMemo(() => db.roles.filter((r) => r.status === "ACTIVE" && (!portal || r.id === user?.roleId)), [db.roles, portal, user?.roleId]);
  const [roleId, setRoleId] = useState<string>(myRole?.id ?? ALL);
  const [chapter, setChapter] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<"chapter" | "role">("chapter");

  const role: Role | undefined = portal ? myRole : roles.find((r) => r.id === roleId);
  const chapterId = chapter === ALL ? undefined : (chapter as ManualChapterId);
  const byRole = !portal && groupBy === "role" && !role;
  const audienceLabel = role?.name ?? "All roles";
  const { visible, groups } = useMemo(() => {
    const visible = filterTopics(manualTopics, { role, chapter: chapterId, query });
    const groups: Group[] = byRole
      ? roles.map((r) => ({ anchor: `role-${r.id}`, title: r.name, description: r.description, topics: filterTopics(visible, { role: r }), showChapter: true })).filter((g) => g.topics.length > 0)
      : byChapter(visible).map((g) => ({ anchor: `chapter-${g.chapter.id}`, title: g.chapter.label, topics: g.topics, showChapter: false }));
    return { visible, groups };
  }, [role, chapterId, query, byRole, roles]);
  const menu = useMemo(() => groups.map((g) => ({ id: g.anchor, label: `${g.title} (${g.topics.length})` })), [groups]);

  if (!can("help.manual.view")) return <EmptyState title="No access" description="Reading the user manual needs the “Read the user manual” permission. Ask your administrator." />;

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
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="hidden lg:block">
            <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
              <TableOfContents title={byRole ? "Roles" : "Chapters"} items={menu} />
            </div>
          </aside>
          <div className="flex min-w-0 flex-col gap-6">
            {groups.map((g) => (
              <TopicGroup key={g.anchor} group={g} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type Group = { anchor: string; title: string; description?: string; topics: ManualTopic[]; showChapter: boolean };

function TopicGroup({ group }: { group: Group }) {
  const { anchor, title, description, topics, showChapter } = group;
  const chapterLabel = (id: ManualChapterId) => manualChapters.find((c) => c.id === id)?.label ?? id;
  return (
    <Card id={anchor} className="scroll-mt-20">
      <CardHeader layout="stack">
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>
        <Accordion type="multiple" variant="plain">
          {topics.map((t) => (
            <AccordionItem
              key={t.id}
              value={`${anchor}:${t.id}`}
              // Topic anchors (/help#topic-id) only where each topic appears once.
              id={showChapter ? undefined : t.id}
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
