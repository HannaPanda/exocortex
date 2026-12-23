# Your account and your settings

Everything here is yours alone: language, clock, appearance, and what happens to
your data. It applies on every device where you are signed in.

## First steps

1. Open the account menu and choose **Settings**, or press `Ctrl + K` and type what you want to change.
2. The dialog opens over the page you are reading. The groups are on the left,
   the search field finds a single setting by its name.
3. Close it with `Esc`. Every change is saved at once.

You see only the groups your role may use: **Account** for everybody,
**Workspace** for its admins and owners, **Administration** for the
deployment's admins.

## Finding your way around the settings

<!-- features: einstellungen-an-einem-ort funktionsuebersicht -->

<a id="einstellungen-an-einem-ort"></a>

### All settings in one dialog over the page

**Account, workspace, and administration are gathered in a settings dialog that overlays the page you are currently on. Groups on the left, a search field at the top, and each group has its own address.**

You open the dialog from the account menu under “Settings”, using the gear icon on a workspace’s home page, or in the command palette, where each group has its own command. The page beneath stays in place. Escape or your browser’s back button closes the dialog again, putting you right back where you were.

Each group has an address: ?einstellungen= and the name of the group are appended to the page’s address, for example ?einstellungen=language for language and time. This lets you bookmark a group or share it with someone. The legacy addresses under /einstellungen and workspace settings continue to work, opening the dialog at the corresponding group.

You only see the groups you have permission to use: members starting from the workspace Administrator role, external tools only as an owner, administration only with administrator privileges for the installation. Search finds groups, individual settings, and sections that remain dedicated pages, such as automations, templates, or the knowledge map’s appearance.

On phones, the dialog fills the entire screen: first the list of groups, then the group itself, and “All settings” leads back to the list.

- **Where:** Account menu, “Settings” entry. Or Ctrl + K and type the name of the group.

<a id="funktionsuebersicht"></a>

### This overview, and what was added since your last visit

**The page you are currently on: a searchable list of what eXocortex can do, in full sentences instead of a list of endpoints. What was added since your last visit appears at the top and is shown in navigation until you acknowledge it.**

On the left are the sections, on the right the features in them, each with a detailed description: how it works, how you use it, and where it stops. The search at the top searches all sections at once across titles, descriptions, keyboard shortcuts, tool names, and setting keys.

The problem this page exists for is not missing documentation, but that this deployment grows faster than the memory of it. Something gets built, used twice, and forgotten, and a year later someone does by hand what has long worked at the press of a button. That is why everything is listed here, including the old things.

What was added since your last visit is marked as “New”, and navigation displays a dot until you click “Acknowledged”. A fresh account has not missed anything and therefore sees no markers, but a manual. Agents query the same list via `exo_features` instead of reciting from memory what this deployment can do.

- **Where:** The question mark at the top of the bar.
- **For agents:** `exo_features`

<!-- /features -->

## Language, time and appearance

<!-- features: sprache-waehlen eigene-zeitzone uhrzeit-24-oder-12-stunden akzentfarbe animationen fokus-modus-beim-schreiben logo-oeffnet-arbeitsbereich -->

<a id="sprache-waehlen"></a>

### eXocortex in your language

**Under Settings → Language and time, you choose which language eXocortex speaks with you: German, English, Spanish, French, Italian, Dutch, Polish, or Brazilian Portuguese. Your choice belongs to your account and therefore applies across every device.**

As long as you do not choose anything, eXocortex follows your browser’s language and falls back to German if the browser requests none of the available languages. If you choose for yourself, your choice applies everywhere, even on a device where you sign in for the first time: there, the initial view still appears in the browser language and switches as soon as your account is loaded.

You can also switch the language before signing in: below the sign-in form, when accepting an invitation, and on the “Forgot password” page. The browser remembers this choice until your account has its own.

The interface is translated, never your content. Page titles, texts, database values, and comments remain as they were written.

The interface is switched section by section. Wherever German text still appears, that section has not yet been translated; until everything has been switched over, another language may still remain German in some places.

Agents read and set the language via `exo_me_preferences` and `exo_me_preferences_set`.

- **Where:** Settings, Language and time.
- **For agents:** `exo_me_preferences`, `exo_me_preferences_set`

<a id="eigene-zeitzone"></a>

### Custom time zone

**Times are based on your device’s time zone. Under Settings → Language and time, you can set a custom time zone for your account instead—for example, so events don’t shift while traveling, or so you can read the time of another location.**

You search for the time zone in a list by location or identifier, such as “Berlin” or “America/New\_York”. It applies on all of your devices to every time in eXocortex: in databases and their input fields, in the calendar, in history, and in activity. “Match device” is the default and follows the device you are currently on.

Emails and push notifications sent to you also state times in your time zone, such as an event reminder or a notification that an automation has failed. When a reminder arrives continues to follow the workspace’s calendar.

Every point in time is stored unambiguously in UTC; the time zone only changes how it is displayed to you. A date without a time is never shifted.

Press Ctrl+K to pin your device’s time zone to your account or return to “Match device”. Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as timeZone (an IANA time zone or null for the device).

- **Where:** Settings, Language and time. Also in the command palette.

<a id="uhrzeit-24-oder-12-stunden"></a>

### Times in 24-hour or 12-hour format

**eXocortex formats every time the way your language does: in German 14:30, in English 2:30 PM. Under Settings → Language and time, you can specify instead that times always appear in 24-hour or always in 12-hour format, regardless of the language.**

Your choice applies everywhere a time appears: in databases (including date ranges and the calendar), in comments, in history, and in settings. The field where you type a time follows it too. You can enter 14:30, 1430, 2:30 pm, or just 9 there, and use the arrow keys to jump in 15-minute steps (with Shift in whole hours).

Times appear in your device’s time zone, or in your own if you have chosen one. A point in time is always stored unambiguously in UTC, which is why someone in another time zone sees the same event at their own local time. A date without a time, such as an all-day event, is never shifted.

Your choice belongs to your account and applies across every device. You can also toggle it with Ctrl+K (“Show times in 24-hour format”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as timeFormat (auto, 24h, or 12h).

- **Where:** Settings, Language and time. Also in the command palette.

<a id="akzentfarbe"></a>

### Accent color: amber, red, violet, or blue

**Under Settings → Appearance, you choose the color eXocortex uses for buttons, selections, focus rings, and highlights: amber (as before), red, violet, or blue. The logo always stays amber.**

Each color is tuned so that text and borders remain just as legible as with amber (WCAG AA). Only the accent color changes; the slate background tones, colors for warnings and errors, and any colors you set in text yourself stay the same.

Your choice belongs to your account and applies across all devices. You can also change it with Ctrl + K (“Accent color: Violet”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as accent (amber, red, violet, or blue).

- **Where:** Settings, Appearance. Also in the command palette.

<a id="animationen"></a>

### Animations: off, subtle, or more

**Under Settings → Appearance, you can choose how much eXocortex moves: not at all, subtle (the default so far), or a bit more. With “more”, menus grow out of the button that opens them, and transitions run slightly longer. If your operating system has reduced motion turned on, everything stays still regardless of what you choose here.**

Every motion conveys something: a menu opens, something loads, a response takes shape. With “off”, all of this simply appears without any transition; loading indicators still wait briefly before showing up so nothing flickers.

Your choice is tied to your account and applies on every device. You can also switch it using Ctrl + K (“Turn off animations”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as motion (off, subtle, or more).

- **Where:** Settings, Appearance. Also in the command palette.

<a id="fokus-modus-beim-schreiben"></a>

### Focus mode: hide everything while typing

**Under Settings → Appearance, you can turn on focus mode. Then navigation, header, and context area smoothly fade out as soon as you type into a page, and slowly return as soon as you move the mouse a little bit.**

Nothing shifts in the process: the controls simply become invisible, and your line stays exactly where it is. A slight twitch of your hand on the touchpad won’t bring them back, only a deliberate movement of about a centimeter. Whatever is under the mouse stays visible, and anything you reach with the Tab key appears immediately. Typing in other fields, like the AI chat or search, and keyboard shortcuts like Ctrl + K won’t fade anything out.

It is turned off by default. You can also toggle it on and off using Ctrl + K (“Turn on focus mode”). Agents read and set it via `exo_me_preferences` and `exo_me_preferences_set`, as typingFocus (true or false). The “Focus” command, which closes navigation and the context panel completely, remains available alongside it.

- **Where:** Settings, Appearance. Also in the command palette.

<a id="logo-oeffnet-arbeitsbereich"></a>

### Choose which workspace the logo opens

**The logo in the top left opens the start page of the last-used workspace. Under Settings, Appearance, you can choose a fixed workspace instead, which then applies across all your devices.**

With a chosen workspace, the logo always takes you to its start page, even if you are currently working in a different one. The same applies when you first sign in.

If you leave the chosen workspace or if it is archived, the logo automatically falls back to the last-used one. Agents read and set this choice using `exo_me_preferences` and `exo_me_preferences_set` (homeWorkspaceId).

- **Where:** Settings, Appearance, Start page section. Can also be found via Ctrl + K with “Logo”.

<!-- /features -->

## Signing in

<!-- features: anmeldung -->

<a id="anmeldung"></a>

### Sign in and reset password

**Sign-in works via email and password, a forgotten password via an emailed link. A deactivated account remains in place but can no longer do anything, preserving attribution on pages.**

You sign in with email and password. The session persists across browser restarts, so you don’t have to sign in again every morning. If you forgot your password, you send yourself a link via email from the sign-in page and set a new one.

Deactivating an account is different from deleting it. The deactivated account remains in place, but can no longer sign in, and all its credentials are gone immediately. This keeps the author’s name on pages instead of displaying "unknown" everywhere.

On a phone, eXocortex can be installed as an app; the address bar disappears and the share menu recognizes it.

- **Where:** The sign-in page.

<!-- /features -->

## Your data

<!-- features: meine-daten-exportieren konto-loeschen -->

<a id="meine-daten-exportieren"></a>

### Export your data

**Under Settings → My Data, you download a ZIP file containing everything eXocortex has stored about your account: account data and settings, your comments, AI chats, jobs, automations, and favorites, the pages you created as Markdown, and a list of your uploads. Other people’s data is not included.**

The export runs in the background. Depending on how many pages you have created, it takes a few seconds or several minutes; you can close the window in the meantime. Once finished, it remains available for download for one week and is deleted afterwards.

The file contains your account, your settings, your sessions, name and history of your tokens and devices, your memberships and shares, your own comments, your AI chats with your messages and the replies, your AI runs with model, tokens, and costs, your calendar accounts and notification preferences, your favorites, saved searches, and templates, the databases and database rows you created, your reminders on date columns, jobs, follow-up questions, and proposed changes, your automations, workflows, and agent profiles, and messages from agents and members to you and from you. Each type is stored as JSON in its own file, and an overview at the beginning lists them all along with their counts.

Not included are passwords, tokens, keys, webhook secrets, and push addresses, comments, notes, and replies from other people, other people’s email addresses, and content from workspaces where you are no longer a member; your own words from there remain included. Other people appear at most with their ID. Pages you created and can only access via a share are included as long as the share is valid. Your uploaded files are listed with their download URL, not the files themselves.

Up to five exports per day. Agents start an export using `exo_account_export_start` and check if it is ready using `exo_account_export_get` or `exo_account_export_list`.

- **Where:** Settings, My data.
- **For agents:** `exo_account_export_start`, `exo_account_export_get`, `exo_account_export_list`

<a id="konto-loeschen"></a>

### Delete your account

**Under Settings → My data, you can delete your account yourself. It is locked immediately and permanently deleted after seven days. Workspaces where you are alone disappear completely; in shared workspaces, your pages remain for the others, without your name.**

Before you confirm anything, eXocortex shows you what will happen: which workspaces will be completely deleted because you are the only member, and in which ones your pages, comments, and files will remain for the other members. There, “Deleted account” will appear instead of your name.

You confirm with your password. After that, the account is locked immediately: all sessions end, and all tokens and connected applications lose their access. After seven days, a background job deletes everything. During this time, only an admin can cancel the deletion; logging in again is not possible.

If you are the sole owner of a workspace that also has other members, transfer ownership first; otherwise eXocortex will refuse the deletion and name the workspace. The last admin cannot delete their account.

What remains: backups, until they expire after about six months; if one of them is restored, eXocortex deletes your account there right away. And whatever has already been sent to an AI provider. Download your data export beforehand if you want to keep anything. Agents can see what a deletion would do using `exo_account_deletion_preview`; they cannot delete an account.

- **Where:** Settings, My data.
- **For agents:** `exo_account_deletion_preview`

<!-- /features -->

---

[All chapters](README.md) · [Questions](faq.md) · [When something does not work](troubleshooting.md)
