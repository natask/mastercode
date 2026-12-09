import {
  OrchestratorMcpFailure,
  ThreadId,
  WorkstreamSlug,
  WorkstreamTask,
  WorkstreamTaskSlug,
  WorkstreamTaskStatus,
  WorkstreamsSnapshot,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Workstreams from "../../../workstream/Workstreams.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Workstreams.Workstreams,
  ],
};

const WorkstreamListTool = Tool.make("t3_workstream_list", {
  ...shared,
  description:
    "List the user's workstreams (folders under the Master home with a workspace.json) and their tasks, with each task folder's path and artifacts.",
  parameters: Schema.Struct({
    workstream: Schema.optionalKey(
      WorkstreamSlug.annotate({ description: "Only this workstream." }),
    ),
  }),
  success: WorkstreamsSnapshot,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const WorkstreamTaskTool = Tool.make("t3_workstream_task", {
  ...shared,
  description:
    "Change a workstream's tasks. `create` adds a task folder. `status` moves a task between next, active, waiting and done. `link` ties a thread (default: the calling thread) to a task; `task: null` unlinks it. Write research, plans and notes as files in the task folder.",
  parameters: Schema.Struct({
    action: Schema.Literals(["create", "status", "link"]),
    workstream: WorkstreamSlug,
    title: Schema.optionalKey(Schema.String.annotate({ description: "For `create`." })),
    task: Schema.optionalKey(
      Schema.NullOr(WorkstreamTaskSlug).annotate({
        description: "For `status` and `link`. Null with `link` unlinks the thread.",
      }),
    ),
    status: Schema.optionalKey(WorkstreamTaskStatus),
    threadId: Schema.optionalKey(ThreadId),
  }),
  success: Schema.Struct({ task: Schema.optionalKey(WorkstreamTask) }),
}).annotate(Tool.Destructive, false);

export const WorkstreamToolkit = Toolkit.make(WorkstreamListTool, WorkstreamTaskTool);
