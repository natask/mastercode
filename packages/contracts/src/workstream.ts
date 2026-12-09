import * as Schema from "effect/Schema";

import { MessageId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";

/** A workstream is a folder under the Master home that holds this file. */
export const WORKSTREAM_FILE_NAME = "workspace.json";
export const WORKSTREAM_TASKS_FOLDER = "tasks";
export const WORKSTREAM_TASK_FILE_NAME = "task.md";
export const INBOX_FOLDER_NAME = "Inbox";

// Kept short so a task tag fits a thread tag's 64 characters.
const WORKSTREAM_SLUG_MAX = 24;
const TASK_SLUG_MAX = 32;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const WorkstreamSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(WORKSTREAM_SLUG_MAX),
  Schema.isPattern(SLUG_PATTERN),
);
export type WorkstreamSlug = typeof WorkstreamSlug.Type;

export const WorkstreamTaskSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(TASK_SLUG_MAX),
  Schema.isPattern(SLUG_PATTERN),
);
export type WorkstreamTaskSlug = typeof WorkstreamTaskSlug.Type;

/** GTD lists. Unknown values on disk read as "next". */
export const WorkstreamTaskStatus = Schema.Literals(["next", "active", "waiting", "done"]);
export type WorkstreamTaskStatus = typeof WorkstreamTaskStatus.Type;

export const WorkstreamRepository = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
});
export type WorkstreamRepository = typeof WorkstreamRepository.Type;

/** What `workspace.json` holds. Repository paths are absolute or relative to the workstream. */
export const WorkstreamFile = Schema.Struct({
  name: TrimmedNonEmptyString,
  repositories: Schema.optional(Schema.Array(WorkstreamRepository)),
});
export type WorkstreamFile = typeof WorkstreamFile.Type;

export const WorkstreamTask = Schema.Struct({
  slug: WorkstreamTaskSlug,
  title: Schema.String,
  status: WorkstreamTaskStatus,
  path: TrimmedNonEmptyString,
  /** Files in the task folder other than task.md, such as research.md and plan.md. */
  artifacts: Schema.Array(Schema.String),
});
export type WorkstreamTask = typeof WorkstreamTask.Type;

export const Workstream = Schema.Struct({
  slug: WorkstreamSlug,
  name: Schema.String,
  root: TrimmedNonEmptyString,
  /** Null until the folder is added as a project. */
  projectId: Schema.NullOr(ProjectId),
  repositories: Schema.Array(WorkstreamRepository),
  tasks: Schema.Array(WorkstreamTask),
});
export type Workstream = typeof Workstream.Type;

export const WorkstreamsSnapshot = Schema.Struct({
  home: TrimmedNonEmptyString,
  inboxProjectId: Schema.NullOr(ProjectId),
  workstreams: Schema.Array(Workstream),
});
export type WorkstreamsSnapshot = typeof WorkstreamsSnapshot.Type;

export const WorkstreamCreateInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  /** Existing folders, by absolute path, the workstream tracks. */
  repositories: Schema.optional(Schema.Array(Schema.Struct({ path: TrimmedNonEmptyString }))),
});
export type WorkstreamCreateInput = typeof WorkstreamCreateInput.Type;

export const WorkstreamTaskCreateInput = Schema.Struct({
  workstream: WorkstreamSlug,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type WorkstreamTaskCreateInput = typeof WorkstreamTaskCreateInput.Type;

export const WorkstreamTaskStatusInput = Schema.Struct({
  workstream: WorkstreamSlug,
  task: WorkstreamTaskSlug,
  status: WorkstreamTaskStatus,
});
export type WorkstreamTaskStatusInput = typeof WorkstreamTaskStatusInput.Type;

/**
 * Links a thread to a task, or unlinks it with `task: null`. `moveIntoWorkstream` also moves
 * an Inbox or No project thread into the workstream's folder.
 */
export const WorkstreamLinkThreadInput = Schema.Struct({
  threadId: ThreadId,
  workstream: WorkstreamSlug,
  task: Schema.NullOr(WorkstreamTaskSlug),
  moveIntoWorkstream: Schema.optional(Schema.Boolean),
});
export type WorkstreamLinkThreadInput = typeof WorkstreamLinkThreadInput.Type;

export const InboxCaptureInput = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
  modelSelection: Schema.optional(ModelSelection),
  /** Ids the caller used with `assets.persistChatAttachments` before capturing. */
  threadId: Schema.optional(ThreadId),
  messageId: Schema.optional(MessageId),
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
});
export type InboxCaptureInput = typeof InboxCaptureInput.Type;

export const InboxCaptureResult = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});
export type InboxCaptureResult = typeof InboxCaptureResult.Type;

export class WorkstreamError extends Schema.TaggedError<WorkstreamError>()("WorkstreamError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const TASK_TAG_PREFIX = "task:";

/** The thread tag that links a thread to a task. */
export const workstreamTaskTag = (workstream: string, task: string): string =>
  `${TASK_TAG_PREFIX}${workstream}/${task}`;

export const parseWorkstreamTaskTag = (
  tag: string,
): { readonly workstream: string; readonly task: string } | null => {
  if (!tag.startsWith(TASK_TAG_PREFIX)) return null;
  const [workstream, task, ...rest] = tag.slice(TASK_TAG_PREFIX.length).split("/");
  if (!workstream || !task || rest.length > 0) return null;
  return { workstream, task };
};

/** The task a thread is linked to, from its tags. */
export const threadWorkstreamTask = (
  tags: ReadonlyArray<string> | undefined,
): { readonly workstream: string; readonly task: string } | null => {
  for (const tag of tags ?? []) {
    const parsed = parseWorkstreamTaskTag(tag);
    if (parsed !== null) return parsed;
  }
  return null;
};

export const workstreamSlugFromName = (name: string, max = WORKSTREAM_SLUG_MAX): string =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "") || "untitled";

export const workstreamTaskSlugFromTitle = (title: string): string =>
  workstreamSlugFromName(title, TASK_SLUG_MAX);
