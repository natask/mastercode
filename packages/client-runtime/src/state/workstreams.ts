import {
  type EnvironmentId,
  threadWorkstreamTask,
  WS_METHODS,
  type Workstream,
  type WorkstreamTask,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Atom, AtomRegistry } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const EMPTY_INPUT = {} as const;

export function createWorkstreamEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  /** Workstreams and their tasks, read from the Master home folder on each refresh. */
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:workstreams:list",
    tag: WS_METHODS.workstreamsList,
    staleTimeMs: 0,
  });
  const listAtom = (environmentId: EnvironmentId) => list({ environmentId, input: EMPTY_INPUT });
  const refreshList = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.refresh(listAtom(environmentId)));

  return {
    listAtom,
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workstreams:create",
      tag: WS_METHODS.workstreamsCreate,
      onSuccess: refreshList,
    }),
    createTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workstreams:create-task",
      tag: WS_METHODS.workstreamsCreateTask,
      onSuccess: refreshList,
    }),
    setTaskStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workstreams:set-task-status",
      tag: WS_METHODS.workstreamsSetTaskStatus,
      onSuccess: refreshList,
    }),
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workstreams:link-thread",
      tag: WS_METHODS.workstreamsLinkThread,
    }),
    capture: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:inbox:capture",
      tag: WS_METHODS.inboxCapture,
      onSuccess: refreshList,
    }),
  };
}

/** A task with the threads linked to it. */
export interface WorkstreamTaskGroup<Thread> {
  readonly task: WorkstreamTask;
  readonly threads: ReadonlyArray<Thread>;
}

/** Threads grouped under each task of a workstream, in the workstream's task order. */
export function groupThreadsByTask<Thread>(
  workstream: Workstream,
  threads: ReadonlyArray<Thread>,
  tagsOf: (thread: Thread) => ReadonlyArray<string> | undefined,
): ReadonlyArray<WorkstreamTaskGroup<Thread>> {
  const byTask = new Map<string, Thread[]>();
  for (const thread of threads) {
    const link = threadWorkstreamTask(tagsOf(thread));
    if (link === null || link.workstream !== workstream.slug) continue;
    const list = byTask.get(link.task);
    if (list === undefined) byTask.set(link.task, [thread]);
    else list.push(thread);
  }
  return workstream.tasks.map((task) => ({ task, threads: byTask.get(task.slug) ?? [] }));
}
