# Desktop and phone

You open MantleOS in a browser or in the phone app. Both reach a memory core that is already installed; neither installs one.

## In a browser

Open your memory core's address, for example `https://mantle.example.com`, and sign in. There is nothing to install. On a memory core with no account yet, the sign-in screen asks you to create your login with the setup code. See [Create your account](../02-first-steps/01-create-account.md).

The app fits a phone screen too: on a narrow window it shows one pane at a time, with a **Back** row.

## The phone app

The MantleOS phone app reaches the same memory core. Chat with the assistant, dictate a journal entry, send in photos and files, and get your reminders. Type your memory core's address in the app, then sign in with your usual email and password.

## The desktop app

There is no desktop installer now. The old desktop app was removed on 2026-11-25. A copy that is already installed keeps its version (v0.7.0) and gets no update, so use the browser instead.

A new desktop app, built on Tauri, is a preview that you build from source. It has no installers and no updates yet. Its [README](https://github.com/crossworks-engineering/mantle-client/blob/main/client/tauri/README.md) says how to build it.

## If it fails

- **Couldn't reach a MantleOS server at …**: open the same address in a browser. If that fails too, the server is down or the address is wrong.

## Next

- [Talk to the assistant](../02-first-steps/02-first-chat.md)
