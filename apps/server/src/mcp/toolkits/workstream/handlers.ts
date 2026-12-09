import { OrchestratorMcpFailure, type WorkstreamError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Workstreams from "../../../workstream/Workstreams.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { WorkstreamToolkit } from "./tools.ts";

const invalid = (error: WorkstreamError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(WorkstreamToolkit, {
  t3_workstream_list: McpToolAccess.reads(({ workstream }) =>
    Workstreams.Workstreams.pipe(
      Effect.flatMap((workstreams) => workstreams.list),
      Effect.map((snapshot) =>
        workstream === undefined
          ? snapshot
          : {
              ...snapshot,
              workstreams: snapshot.workstreams.filter((entry) => entry.slug === workstream),
            },
      ),
      Effect.mapError(invalid),
    ),
  ),
  t3_workstream_task: McpToolAccess.writes((params) =>
    Effect.gen(function* () {
      const workstreams = yield* Workstreams.Workstreams;
      const missing = (field: string) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `\`${params.action}\` needs \`${field}\`.`,
        });
      switch (params.action) {
        case "create": {
          const title = params.title?.trim();
          if (!title) return yield* missing("title");
          return {
            task: yield* workstreams
              .createTask({ workstream: params.workstream, title })
              .pipe(Effect.mapError(invalid)),
          };
        }
        case "status": {
          if (params.task == null) return yield* missing("task");
          if (params.status === undefined) return yield* missing("status");
          return {
            task: yield* workstreams
              .setTaskStatus({
                workstream: params.workstream,
                task: params.task,
                status: params.status,
              })
              .pipe(Effect.mapError(invalid)),
          };
        }
        case "link": {
          if (params.task === undefined) return yield* missing("task");
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const threadId = params.threadId ?? scope.thread?.threadId;
          if (threadId === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Give `threadId`: this call does not come from a thread.",
            });
          }
          yield* workstreams
            .linkThread({ threadId, workstream: params.workstream, task: params.task ?? null })
            .pipe(Effect.mapError(invalid));
          return {};
        }
      }
    }),
  ),
});
