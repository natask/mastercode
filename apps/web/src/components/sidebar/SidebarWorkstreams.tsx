import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { groupThreadsByTask } from "@t3tools/client-runtime/state/workstreams";
import type {
  EnvironmentId,
  ScopedThreadRef,
  Workstream,
  WorkstreamTask,
  WorkstreamTaskStatus,
} from "@t3tools/contracts";
import {
  ChevronDownIcon,
  GlobeIcon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useComposerDraftStore } from "../../composerDraftStore";
import { m } from "../../i18n/messages";
import { setActivePreviewTab, useActivePreviewSessions } from "../../previewStateStore";
import { useEnvironmentQuery } from "../../state/query";
import { useTerminalLabelsByThreadKey } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { workstreamEnvironment } from "../../state/workstreams";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

const ROW_CLASS =
  "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const STATUS_DOT: Record<WorkstreamTaskStatus, string> = {
  next: "bg-sidebar-muted-foreground/50",
  active: "bg-info",
  waiting: "bg-warning",
  done: "bg-success",
};

const STATUS_LABEL = {
  next: msg({ context: "workstream task status" })`Next`,
  active: msg({ context: "workstream task status" })`Active`,
  waiting: msg({ context: "workstream task status" })`Waiting`,
  done: msg({ context: "workstream task status" })`Done`,
} as const;

interface SidebarWorkstreamsProps {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}

/** Workstreams from the Master home folder, each task with its chats, terminals and browser tabs. */
export function SidebarWorkstreams(props: SidebarWorkstreamsProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [creating, setCreating] = useState(false);
  const primary = props.environmentIds[0];
  if (primary === undefined) return null;
  return (
    <section data-testid="sidebar-workstreams" className="mb-3 flex flex-col gap-px">
      <div className="group/workstreams flex items-center gap-1 pr-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T>Workstreams</T>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 transition-transform", collapsed && "-rotate-90")}
          />
        </button>
        <IconAction
          ariaLabel={gt`Capture to Inbox`}
          label={<T>Capture to Inbox</T>}
          onClick={() => setCapturing((v) => !v)}
        >
          <InboxIcon aria-hidden />
        </IconAction>
        <IconAction
          ariaLabel={gt`New workstream`}
          label={<T>New workstream</T>}
          onClick={() => setCreating((v) => !v)}
        >
          <PlusIcon aria-hidden />
        </IconAction>
      </div>
      {creating ? (
        <NewWorkstream environmentId={primary} onDone={() => setCreating(false)} />
      ) : null}
      {capturing ? (
        <InboxCapture
          environmentId={primary}
          threads={props.threads}
          onDone={(thread) => {
            setCapturing(false);
            if (thread) props.onOpenThread(thread);
          }}
        />
      ) : null}
      {collapsed
        ? null
        : props.environmentIds.map((environmentId) => (
            <EnvironmentWorkstreams
              key={environmentId}
              environmentId={environmentId}
              threads={props.threads}
              onOpenThread={props.onOpenThread}
            />
          ))}
    </section>
  );
}

function IconAction(props: {
  readonly ariaLabel: string;
  readonly label: ReactNode;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={props.ariaLabel}
          onClick={props.onClick}
        />
      }
      label={props.label}
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

function InboxCapture(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onDone: (thread: ScopedThreadRef | null) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const capture = useAtomCommand(workstreamEnvironment.capture, { reportFailure: false });
  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed === "" || pending) return;
    setPending(true);
    const drafts = useComposerDraftStore.getState();
    // Without a model of its own, a capture runs on the one used last.
    const latest = props.threads
      .filter((thread) => thread.environmentId === props.environmentId)
      .reduce<EnvironmentThreadShell | null>(
        (best, thread) => (best === null || thread.updatedAt > best.updatedAt ? thread : best),
        null,
      );
    const modelSelection =
      (drafts.stickyActiveProvider === null
        ? undefined
        : drafts.stickyModelSelectionByProvider[drafts.stickyActiveProvider]) ??
      latest?.modelSelection;
    const result = await capture({
      environmentId: props.environmentId,
      input: { text: trimmed, ...(modelSelection ? { modelSelection } : {}) },
    });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not capture to the Inbox`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
      return;
    }
    setText("");
    toastManager.add({ type: "success", title: gt`Captured to the Inbox` });
    props.onDone(scopeThreadRef(props.environmentId, result.value.threadId));
  };
  return (
    <form
      className="px-1 pb-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label={gt`Capture to Inbox`}
        placeholder={gt`Capture anything, then press Enter`}
        value={text}
        disabled={pending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onDone(null);
        }}
      />
    </form>
  );
}

function NewWorkstream(props: {
  readonly environmentId: EnvironmentId;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const create = useAtomCommand(workstreamEnvironment.create, { reportFailure: false });
  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed === "" || pending) return;
    setPending(true);
    const result = await create({ environmentId: props.environmentId, input: { name: trimmed } });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not create the workstream`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
      return;
    }
    props.onDone();
  };
  return (
    <form
      className="px-1 pb-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label={gt`Workstream name`}
        placeholder={gt`Workstream name`}
        value={name}
        disabled={pending}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onDone();
        }}
      />
    </form>
  );
}

function EnvironmentWorkstreams(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const list = useEnvironmentQuery(workstreamEnvironment.listAtom(props.environmentId));
  const workstreams = list.data?.workstreams ?? [];
  const threads = props.threads.filter((thread) => thread.environmentId === props.environmentId);
  if (workstreams.length === 0) {
    return list.data === undefined ? null : (
      <p className="px-(--sidebar-row-content-inset) py-1 text-xs text-sidebar-muted-foreground">
        <T>No workstreams yet. Press + to start one.</T>
      </p>
    );
  }
  return workstreams.map((workstream) => (
    <WorkstreamRow
      key={workstream.slug}
      environmentId={props.environmentId}
      workstream={workstream}
      threads={threads}
      onOpenThread={props.onOpenThread}
    />
  ));
}

function WorkstreamRow(props: {
  readonly environmentId: EnvironmentId;
  readonly workstream: Workstream;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const createTask = useAtomCommand(workstreamEnvironment.createTask, { reportFailure: false });
  const groups = groupThreadsByTask(
    props.workstream,
    props.threads,
    (thread) => thread.source.tags,
  );
  const open = groups.filter((group) => group.task.status !== "done");
  const done = groups.filter((group) => group.task.status === "done");
  const addTask = async () => {
    const trimmed = title.trim();
    if (trimmed === "") return;
    const result = await createTask({
      environmentId: props.environmentId,
      input: { workstream: props.workstream.slug, title: trimmed },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not create the task`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
      return;
    }
    setTitle("");
    setAdding(false);
  };
  return (
    <div className="flex flex-col gap-px">
      <div className="group/workstream flex items-center">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          className={cn(ROW_CLASS, "font-medium text-sidebar-foreground/90")}
        >
          <span className="min-w-0 flex-1 truncate">{props.workstream.name}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        </button>
        <span className="opacity-0 focus-within:opacity-100 group-hover/workstream:opacity-100 pointer-coarse:opacity-100">
          <IconAction
            ariaLabel={gt`New task`}
            label={<T>New task</T>}
            onClick={() => {
              setCollapsed(false);
              setAdding(true);
            }}
          >
            <PlusIcon aria-hidden />
          </IconAction>
        </span>
      </div>
      {collapsed ? null : (
        <div className="flex flex-col gap-px pl-2">
          {adding ? (
            <form
              className="px-1"
              onSubmit={(event) => {
                event.preventDefault();
                void addTask();
              }}
            >
              <Input
                autoFocus
                size="sm"
                aria-label={gt`Task title`}
                placeholder={gt`Task title`}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setAdding(false);
                }}
              />
            </form>
          ) : null}
          {open.map((group) => (
            <TaskRow
              key={group.task.slug}
              environmentId={props.environmentId}
              workstream={props.workstream}
              task={group.task}
              threads={group.threads}
              onOpenThread={props.onOpenThread}
            />
          ))}
          {done.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowDone((value) => !value)}
              className={cn(ROW_CLASS, "text-xs text-sidebar-muted-foreground")}
            >
              {showDone ? gt`Hide done` : gt`${{ count: done.length }} done`}
            </button>
          ) : null}
          {showDone
            ? done.map((group) => (
                <TaskRow
                  key={group.task.slug}
                  environmentId={props.environmentId}
                  workstream={props.workstream}
                  task={group.task}
                  threads={group.threads}
                  onOpenThread={props.onOpenThread}
                />
              ))
            : null}
          {open.length === 0 && done.length === 0 && !adding ? (
            <p className="px-(--sidebar-row-content-inset) py-1 text-xs text-sidebar-muted-foreground">
              <T>No tasks yet.</T>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

const NEXT_STATUS: Record<WorkstreamTaskStatus, WorkstreamTaskStatus> = {
  next: "active",
  active: "waiting",
  waiting: "done",
  done: "next",
};

function TaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly workstream: Workstream;
  readonly task: WorkstreamTask;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [expanded, setExpanded] = useState(props.task.status === "active");
  const setStatus = useAtomCommand(workstreamEnvironment.setTaskStatus, { reportFailure: false });
  const { task } = props;
  const nextStatus = NEXT_STATUS[task.status];
  return (
    <div className="flex flex-col gap-px">
      <div className="flex items-center">
        <button
          type="button"
          aria-label={gt`${{ status: resolve(STATUS_LABEL[task.status]) }}. Mark ${{ next: resolve(STATUS_LABEL[nextStatus]) }}`}
          onClick={() =>
            void setStatus({
              environmentId: props.environmentId,
              input: { workstream: props.workstream.slug, task: task.slug, status: nextStatus },
            })
          }
          className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className={cn("size-2 rounded-full", STATUS_DOT[task.status])} />
        </button>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={cn(
            ROW_CLASS,
            "pl-1",
            task.status === "done" && "text-sidebar-muted-foreground line-through",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{task.title}</span>
          {props.threads.length > 0 ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground">
              {props.threads.length}
            </span>
          ) : null}
        </button>
      </div>
      {expanded ? (
        <TaskSessions
          environmentId={props.environmentId}
          threads={props.threads}
          onOpenThread={props.onOpenThread}
        />
      ) : null}
    </div>
  );
}

/** A task's sessions in three groups: its chats, their terminals, and their browser tabs. */
function TaskSessions(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const terminalKeys = new Set(
    props.threads.map((thread) => `${thread.environmentId}:${thread.id}`),
  );
  const terminalLabels = useTerminalLabelsByThreadKey([props.environmentId], terminalKeys);
  const previews = useActivePreviewSessions();
  if (props.threads.length === 0) {
    return (
      <p className="py-1 pl-7 text-xs text-sidebar-muted-foreground">
        <T>No threads yet. Use Move to workstream on a thread to link one.</T>
      </p>
    );
  }
  const terminals = props.threads.flatMap((thread) => {
    const label = terminalLabels.get(`${thread.environmentId}:${thread.id}`);
    return label === undefined ? [] : [{ thread, label }];
  });
  const tabs = props.threads.flatMap((thread) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const state = previews[scopedThreadKey(ref)];
    if (state === undefined) return [];
    return Object.values(state.sessions).map((session) => ({
      ref,
      tabId: session.tabId,
      label:
        session.navStatus._tag === "Idle"
          ? thread.title
          : session.navStatus.title || session.navStatus.url,
    }));
  });
  const open = (thread: EnvironmentThreadShell) =>
    props.onOpenThread(scopeThreadRef(thread.environmentId, thread.id));
  return (
    <div className="flex flex-col gap-px pb-1 pl-5">
      <SessionGroup icon={<MessageSquareIcon aria-hidden />} label={<T>Chats</T>}>
        {props.threads.map((thread) => (
          <SessionRow key={thread.id} onClick={() => open(thread)}>
            {thread.title}
          </SessionRow>
        ))}
      </SessionGroup>
      {terminals.length > 0 ? (
        <SessionGroup icon={<SquareTerminalIcon aria-hidden />} label={<T>Terminals</T>}>
          {terminals.map(({ thread, label }) => (
            <SessionRow key={thread.id} onClick={() => open(thread)}>
              {label}
            </SessionRow>
          ))}
        </SessionGroup>
      ) : null}
      {tabs.length > 0 ? (
        <SessionGroup icon={<GlobeIcon aria-hidden />} label={<T>Browser</T>}>
          {tabs.map((tab) => (
            <SessionRow
              key={tab.tabId}
              onClick={() => {
                setActivePreviewTab(tab.ref, tab.tabId);
                props.onOpenThread(tab.ref);
              }}
            >
              {tab.label}
            </SessionRow>
          ))}
        </SessionGroup>
      ) : null}
    </div>
  );
}

function SessionGroup(props: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-px">
      <div className="flex h-6 items-center gap-1.5 px-(--sidebar-row-content-inset) text-2xs font-medium uppercase tracking-wide text-sidebar-muted-foreground [&_svg]:size-3">
        {props.icon}
        {props.label}
      </div>
      {props.children}
    </div>
  );
}

function SessionRow(props: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button type="button" onClick={props.onClick} className={cn(ROW_CLASS, "h-6 text-xs")}>
      <span className="min-w-0 flex-1 truncate text-sidebar-foreground/80">{props.children}</span>
    </button>
  );
}
