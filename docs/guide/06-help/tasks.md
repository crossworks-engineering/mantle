---
title: Tasks
toolGroups: [tasks]
---

## Tasks

Tasks are the things you need to do, each with a status, a priority and an
optional due date. It is a plain list the assistant can read and add to while
you talk, so a promise made in conversation is not lost.

- **New** opens the form: **Title**, **Status** (To do, In progress,
  Blocked, Done), **Priority** (low, normal, high), **Due**, **Tags** and
  **Notes**. Then **Save task**.
- Tasks sit in folders. **New task inside** on a folder's menu makes one there.
- Switch between the list and the board. The board has three columns: To do,
  In progress and Done. Drag a card to change its status. A blocked task sits
  under In progress with a badge.
- Overdue tasks are flagged on the list. **Mark done** closes a task, and
  **Reopen** puts it back.
- Open a task to add a **Checklist** of steps. Notes on progress go in the
  task's **Notes**.
- **Archive** hides a finished task without deleting it. **Archived** shows
  them again.

**Files on a task.** A task can hold up to 5 files: screenshots, logs and
PDFs.

- Drop a file on an open task, paste a screenshot (Ctrl or Cmd+V), or use
  **Attach**.
- Types: png, jpg, gif, webp, pdf, txt, log, md, json and csv. Each file can
  be at most 10 MB.
- Who can read the task can open its files. Who can edit the task can add or
  remove a file.
- Archiving a task keeps its files. Deleting a task deletes its files too.
- The files sit in **Files > Auto-filed > Task files**, one folder per task,
  where Admin users can see them. They are stored by name only: Mantle does
  not read them into the memory core.

**Report a bug, ask for a feature or make a request.** Make a task, put
screenshots or logs on it, then send it.

- Pick what it is (**Bug**, **Feature** or **Request**) and press **Send to
  Admin**. On a box linked to a Control Center, **Send to IT** sends it to
  the central team (the button shows the name it has there).
- What you send is a copy of the task with its files: at once for Admin, and
  as it is when the Control Center collects it (within about 5 minutes) for
  IT. A change after that stays on your task only. A task is sent once.
- When the work is done, you get the reply on your own task: it becomes
  done, with a short note and the version that has the fix.
- Admin users find what arrived in the Admin workspace's tasks, with the
  sender's name and the files. **Reply** writes the note (once) and marks
  both tasks done.

## Assistant

- "Add a task: order the replacement seal, high priority, due Friday."
- "What's overdue?"
- "Mark the seal task done."
- "Note on the seal task: supplier says two weeks."
- "Look at the screenshot on the seal task. What does the error say?"
- "Report a bug to Admin: the export drops the dates. Attach this log."

If you say "I must remember to chase the invoice", ask the assistant to make it
a task.

## Technical

A task is an item in the memory core with status, priority and due-date fields, and
it is indexed like everything else, so search matches both the task text and
the people and places it mentions. The assistant uses `task_list`,
`task_get`, `task_create`, `task_update` and `task_delete`. Tasks have no
comments: progress goes in the task's notes. The assistant adds it to the
end of the notes (`appendBody`), with the time and who wrote it, so two
writers keep each other's text.

Files on a task use `task_file_add`, `task_file_get` and `task_file_remove`,
and `task_get` lists them. `task_file_get` shows an image to the assistant and
gives a text file's words. The API routes are `POST /api/tasks/:id/files` (one
multipart `file`) and `GET` or `DELETE /api/tasks/:id/files/:fileId`. The
task's right is the one rule: read the task to open a file, edit it to add or
remove one. The file work runs as the named system step `task-files`, because
the folder is Mantle's own.

A submission uses `task_submit` (`POST /api/tasks/:id/submit`, `{ kind, to }`)
and `task_reply` (`POST /api/tasks/:id/reply`, `{ note, version? }`).
`GET /api/tasks/submit` lists the buttons this box shows. Both acts need the
right to edit the task; the copy in Admin and the reply on the sender's task
are the named system step `submissions`. The task keeps the submission in
`data.submission`, which only Mantle writes (a task edit keeps it as it is).

Tasks do not remind you on their own. Reminders come from events, and anything
that should reach you unprompted is a heartbeat: a scheduled agent turn that
can read your tasks and message you.
