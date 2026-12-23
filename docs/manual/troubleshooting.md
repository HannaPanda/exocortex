# When something does not work

Look for what you see, then do the steps in order.

## A function from this handbook is missing

1. Many functions are off by default. Look at the **Settings** line of the
   function: that is the switch.
2. Ask who may change it. A workspace's settings belong to its admins, the
   deployment's to the administration.
3. Your role may be too small. Guests only read
   ([roles](workspaces-and-navigation.md#who-may-do-what)).

## I cannot open a page somebody sent me

1. Check that you are signed in with the right account.
2. Ask for the page to be shared with that account. An address alone gives no
   access, and a page you may not see looks the same as one that does not exist.

## Search does not find something

1. Wait a few seconds after writing: the index follows the page.
2. Is it in a file? A scan has to be read first. The file on the page shows
   whether its text is ready.
3. Try one rare word instead of a sentence. Finding by meaning only works where
   it is switched on.

## The AI does not answer

1. Read the line under the question. It names the reason: no quota, a key that
   was refused, no provider reachable.
2. Try another model in the chat's model menu.
3. A key of your own: test it under **Settings → AI providers**.
4. **View run** under an answer shows its steps:
   the [run inspector](ai-providers-and-limits.md#lauf-inspektor).

## The AI does not see my picture or file

1. Wait until the file's text is ready.
2. A picture needs a model that sees, or one set up to describe pictures.

## No mail arrives

1. Look into the spam folder.
2. Check **Settings → Notifications**.
3. The administration can test the relay: [`docs/mail.md`](../mail.md).

## No notification arrives on the device

1. Allow notifications for eXocortex in the browser or the phone.
2. Register this device under **Settings → Notifications**. On an iPhone,
   install eXocortex to the home screen first.
3. Look at which occasions are switched on for this very device.

## A PDF export fails

1. Open the export's log. It names the line LaTeX stopped at.
2. Try the export without a template of your own.

## A connected program gets no answer

1. Look at **Settings → Connections**: is the connection still there?
2. A `read` token cannot write, and a confined one sees only its pages.
3. Does the program miss a new tool? Have it load its tool list again.

## An upload stops

1. Choose the same file again. A large upload goes on where it ended, for a day.
2. The message names a limit when there is one: size of a file, or storage of the
   workspace.

## Reporting a fault

Open an issue in the repository, with what you did, what you expected and what
you saw. Leave out names and content. A security problem goes the private way:
[`SECURITY.md`](../../SECURITY.md).
