# Workstreams and the Inbox

A workstream is a folder for one area of work. It holds the repositories you work in and a folder per task. Everything lives on disk, so any file sync or Git repository can carry it between machines.

## Where it lives

Workstreams live under your Master home, `~/Master` unless the server sets `MASTER_HOME`:

```
~/Master/
  Inbox/
  <workstream>/
    workspace.json
    tasks/<task>/
      task.md
      research.md, plan.md, notes.md
```

`workspace.json` names the workstream and lists its repositories. `task.md` holds the task's title and status: next, active, waiting or done. Agents keep their research, plans and notes as files in the task folder.

## Start one

Press + next to Workstreams in the sidebar and name it. The workstream is also added as a project, so you can start threads in it like any other project. Add repositories from its project settings.

## Link threads to tasks

Open a thread's menu and choose Move to workstream. Pick a workstream and a task, or make new ones. A chat from the Inbox or without a project also moves into the workstream's folder. A thread in another project keeps its own folder.

To undo it, open Move to workstream again and choose Remove from task.

In the sidebar, each task lists its chats, the terminals they have open, and their browser tabs. Click the dot next to a task to move it through next, active, waiting and done.

## The Inbox

Press the Inbox button next to Workstreams, type anything, and press Enter. Each capture starts a thread in the Inbox. Its agent does small things directly, and starts a subagent for anything bigger. When a capture turns into real work, move it to a workstream.

Agents can list workstreams and create, update and link tasks with the `t3_workstream_list` and `t3_workstream_task` tools.
