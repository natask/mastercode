import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type ScopedThreadRef, threadWorkstreamTask } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { m } from "../../i18n/messages";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { closeWorkstreamDialog, workstreamDialogAtom } from "../../state/workstreamDialog";
import { workstreamEnvironment } from "../../state/workstreams";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";

const NEW = "__new__";

export function WorkstreamDialogHost() {
  const thread = useAtomValue(workstreamDialogAtom);
  return thread === null ? null : <WorkstreamDialog key={thread.threadId} thread={thread} />;
}

function WorkstreamDialog({ thread }: { readonly thread: ScopedThreadRef }) {
  const gt = useGT();
  const shell = useThreadShell(thread);
  const linked = threadWorkstreamTask(shell?.source.tags);
  const list = useEnvironmentQuery(workstreamEnvironment.listAtom(thread.environmentId));
  const workstreams = list.data?.workstreams ?? [];
  const [workstream, setWorkstream] = useState<string | null>(linked?.workstream ?? null);
  const [task, setTask] = useState<string | null>(linked?.task ?? null);
  const [newWorkstreamName, setNewWorkstreamName] = useState("");
  const [newTaskTitle, setNewTaskTitle] = useState(shell?.title ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useAtomCommand(workstreamEnvironment.create, { reportFailure: false });
  const createTask = useAtomCommand(workstreamEnvironment.createTask, { reportFailure: false });
  const link = useAtomCommand(workstreamEnvironment.linkThread, { reportFailure: false });

  const chosenWorkstream = workstream ?? (workstreams.length === 0 ? NEW : null);
  const selected = workstreams.find((entry) => entry.slug === chosenWorkstream) ?? null;
  const chosenTask =
    chosenWorkstream === NEW || (selected !== null && selected.tasks.length === 0) ? NEW : task;
  const ready =
    chosenWorkstream !== null &&
    (chosenWorkstream !== NEW || newWorkstreamName.trim() !== "") &&
    chosenTask !== null &&
    (chosenTask !== NEW || newTaskTitle.trim() !== "");

  const fail = (result: Parameters<typeof squashAtomCommandFailure>[0], fallback: string) => {
    setPending(false);
    setError(errorDisplayMessage(squashAtomCommandFailure(result), m) ?? fallback);
  };

  const submit = async () => {
    if (!ready || pending || chosenWorkstream === null || chosenTask === null) return;
    setPending(true);
    setError(null);
    const environmentId = thread.environmentId;
    let workstreamSlug = chosenWorkstream;
    if (workstreamSlug === NEW) {
      const created = await create({ environmentId, input: { name: newWorkstreamName.trim() } });
      if (created._tag === "Failure") return fail(created, gt`Could not create the workstream.`);
      workstreamSlug = created.value.slug;
    }
    let taskSlug = chosenTask;
    if (taskSlug === NEW) {
      const created = await createTask({
        environmentId,
        input: { workstream: workstreamSlug, title: newTaskTitle.trim() },
      });
      if (created._tag === "Failure") return fail(created, gt`Could not create the task.`);
      taskSlug = created.value.slug;
    }
    const result = await link({
      environmentId,
      input: {
        threadId: thread.threadId,
        workstream: workstreamSlug,
        task: taskSlug,
        moveIntoWorkstream: true,
      },
    });
    if (result._tag === "Failure") return fail(result, gt`Could not move the thread.`);
    toastManager.add({ type: "success", title: gt`Thread moved to workstream` });
    closeWorkstreamDialog();
  };

  const unlink = async () => {
    if (linked === null || pending) return;
    setPending(true);
    setError(null);
    const result = await link({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, workstream: linked.workstream, task: null },
    });
    if (result._tag === "Failure")
      return fail(result, gt`Could not remove the thread from its task.`);
    toastManager.add({ type: "success", title: gt`Thread removed from its task` });
    closeWorkstreamDialog();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) closeWorkstreamDialog();
      }}
    >
      <DialogPopup className="max-h-[min(40rem,85dvh)]" showCloseButton={!pending}>
        <DialogHeader className="shrink-0">
          <DialogTitle>
            <T>Move to workstream</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Link this thread to a task. A chat from the Inbox or without a project also moves into
              the workstream's folder.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="workstream-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="space-y-4"
          >
            <fieldset className="space-y-2" disabled={pending}>
              <legend className="mb-2 text-sm font-medium">
                <T>Workstream</T>
              </legend>
              <RadioGroup
                aria-label={gt`Workstream`}
                value={chosenWorkstream ?? ""}
                onValueChange={(value) => {
                  setWorkstream(value as string);
                  setTask(null);
                }}
              >
                {workstreams.map((entry) => (
                  <label
                    key={entry.slug}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <Radio value={entry.slug} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{entry.name}</span>
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {entry.root}
                      </span>
                    </span>
                  </label>
                ))}
                <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3">
                  <Radio value={NEW} />
                  <span className="text-sm font-medium">
                    <T>New workstream</T>
                  </span>
                </label>
              </RadioGroup>
              {chosenWorkstream === NEW ? (
                <Input
                  aria-label={gt`Workstream name`}
                  placeholder={gt`Workstream name`}
                  value={newWorkstreamName}
                  onChange={(event) => setNewWorkstreamName(event.target.value)}
                  autoFocus
                />
              ) : null}
            </fieldset>
            {chosenWorkstream !== null ? (
              <fieldset className="space-y-2" disabled={pending}>
                <legend className="mb-2 text-sm font-medium">
                  <T>Task</T>
                </legend>
                {selected !== null && selected.tasks.length > 0 ? (
                  <RadioGroup
                    aria-label={gt`Task`}
                    value={chosenTask ?? ""}
                    onValueChange={(value) => setTask(value as string)}
                  >
                    {selected.tasks.map((entry) => (
                      <label
                        key={entry.slug}
                        className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
                      >
                        <Radio value={entry.slug} />
                        <span className="text-sm font-medium">{entry.title}</span>
                      </label>
                    ))}
                    <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3">
                      <Radio value={NEW} />
                      <span className="text-sm font-medium">
                        <T>New task</T>
                      </span>
                    </label>
                  </RadioGroup>
                ) : null}
                {chosenTask === NEW ? (
                  <Input
                    aria-label={gt`Task title`}
                    placeholder={gt`Task title`}
                    value={newTaskTitle}
                    onChange={(event) => setNewTaskTitle(event.target.value)}
                  />
                ) : null}
              </fieldset>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter className="shrink-0">
          {linked !== null ? (
            <Button variant="ghost" className="sm:mr-auto" onClick={unlink} disabled={pending}>
              <T>Remove from task</T>
            </Button>
          ) : null}
          <Button variant="outline" onClick={closeWorkstreamDialog} disabled={pending}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="workstream-form" disabled={pending || !ready}>
            {pending ? <T>Saving…</T> : <T>Move thread</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
