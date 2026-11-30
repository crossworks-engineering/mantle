# Apps

Have the assistant build a small app for you, try it, refine it, then make it live and share it.

An app is a small single-purpose screen: a tip calculator, a job sheet, a stock count, a dashboard. The **Appsmith** agent writes the code. It runs in a sealed sandbox inside MantleOS, in your theme.

## Build an app

1. Ask the assistant what it should do, not how to code it: "Build me an app for logging generator hours: date, hours run, who ran it, and a total per month."
2. Appsmith writes the app, builds it and fixes its own build errors. It tells you where to find the app.
3. Open it from **Apps**. The **Builder** view shows the draft running.
4. With the app open, ask the assistant for changes: "Round the totals", "Add a filter by month". Each change rebuilds the preview.
5. Click **Publish** to make the draft live.

You can also click **New app** on the Apps screen first, then describe it to the assistant with the app open.

## Draft and live

| Button      | What it does                                                                     |
| ----------- | -------------------------------------------------------------------------------- |
| **Preview** | Builds the draft and refreshes the preview. The live app does not change.        |
| **Publish** | Builds the draft and makes it live. A draft that does not build never goes live. |
| **Discard** | Throws the draft away.                                                           |

### Publishing another person's draft

The draft records who changed it. Your own assistant's changes count as yours. When someone else changed the draft, **Publish** names that person and asks you to confirm before their changes go live. It asks the same when more than one person changed the draft, or when no one is recorded: a draft from before this check, or one a script wrote. Look at the draft first: ask the assistant to compare it with the live app. The same check holds when an assistant publishes: it tells you whose draft it is and publishes only when you say so. Each confirmed publish of another person's draft is written to the audit log.

## Views

Pick a view from the **View** menu in the app header:

- **Builder**: the running app.
- **Code**: the source files. Edit by hand, **Format**, then **Save** to the draft. Save before asking Appsmith for more, because its edits replace unsaved ones.
- **History**: every publish as a version, plus snapshots of code and data. **Take snapshot** before a risky change. Restore code to the draft, restore the data, or roll the whole app back to a snapshot.
- **Activity**: who opened and used the shared app.

## Share an app

After the first publish, click **Access**:

- **Share with** a workspace: its users run the app, signed in with their own logins. With **Writable** on they also write its data. An app shared beyond Admin reads only what every workspace that holds it reads. See [Who can use a memory core](../04-concepts/05-access-tiers.md).
- **Open link**: anyone with the link sees it full screen, read-only, with no access to your memory core's tools.
- **MCP access**: the users who run the app reach its data from their own MCP client. Off by default.

Treat a public link as a secret. Close it in the same panel.

## Tips

- Start small, then ask for one change at a time.
- One app, one job. Two small apps work better than one large one.
- If it needs outside data, name the service. See [App data](11-apps-data.md).
- An app can show a picture or drawing from Files, and make a PDF report. Say which file or what the report should hold.
- Ask what changed: "What changed in the stock app since last week?" Appsmith compares the versions in **History**.

The app authoring guide ([app-authoring-guide.md](../../app-authoring-guide.md)) has the full detail: the libraries an app may use, the code tools and the history tools.

## Next

- [App data](11-apps-data.md)
- Screen help: [Apps](../06-help/apps.md)
