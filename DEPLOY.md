# OwnWard Advisor Training: setup

The website and its data both live in your Google Sheet "Training login sheets":

- `apps-script/Code.gs`: the server code (logins, progress, special cases, settings).
- `apps-script/Index.html`: the website itself. It is a copy of `web/index.html`.

The web app is deployed with **Who has access: Anyone within The Financialist**. Google makes people sign in with a company Google account before the page even opens, and the script also refuses any email that is not `@thefinancialist.co`.

## 1. Put both files in Apps Script

1. Open the Sheet: **Extensions > Apps Script**.
2. **Code.gs**: delete what is there, paste the whole of `apps-script/Code.gs`, and save.
3. **Index**: click **+** next to "Files", choose **HTML**, and name it `Index` (Apps Script adds `.html`). Delete what is there, paste the whole of `apps-script/Index.html`, and save.
4. Run **setup** once if you have not already (it adds any missing tabs and columns, and gives a password to anyone without one).

## 2. Deploy

1. **Deploy > Manage deployments**, then click the pencil (Edit) on your deployment.
2. Version: **New version**. Execute as: **Me**. Who has access: **Anyone within The Financialist**.
3. Click **Deploy**. The link stays the same.

Open the link. Google asks for a company Google sign-in if needed, then the OwnWard sign-in page appears. That link is the website: share it with the team.

Every time `Code.gs` or `Index.html` changes, paste the new version and deploy a **New version** again.

## Signing in: the Google account is the login

On the web app link, people do not type a password. The site reads the @thefinancialist.co Google account they opened it with and signs them in automatically.

- **First visit:** they are added to the Users tab (name taken from the email, for example `hardik.gangar` becomes "Hardik Gangar") and LoginLog gets a "first visit (Google account)" row.
- **Every later visit:** LoginLog gets a "sign-in (Google account)" row and `lastLogin` updates in Users.
- **Admins:** set `role` to `admin` in the Users tab, or use the app's Users tab. Hardik and Nikunj are already admins.
- **Turning someone off:** Deactivate them in the app's Users tab, or set `active` to FALSE in the sheet.
- After pasting this version of `Code.gs`, run **setup** once from the editor and approve the new permission (reading the visitor's email address). Then deploy a New version.

The old `password` column is no longer used for sign-in on the web app; you can clear it.

## Who can get in

- Only `@thefinancialist.co` emails. Sign-up, sign-in and admin-created logins all refuse other emails, on the page and on the server.
- Company emails that use **Create your login** get in straight away.
- To allow another domain later, add it to `ALLOWED_DOMAINS` at the top of `Code.gs` and to `DOMAIN` in the page.

## What lands in the Sheet

- **Users:** everyone with a login: name, email, role, status, last sign-in, and their password in the `password` column (plain text, by request). Keep the Sheet's sharing on **Restricted** so only admins can read it.
- **LoginLog:** one line per sign-up, sign-in and approval, with date and time.
- **Summary:** one readable row per person: topics clear, % clear, modules complete, quiz attempts, last and best score, last active.
- **Progress, Sessions, SpecialCases, Settings:** used by the app.

To add people in bulk, type rows in the Users tab (`email`, `name`, `role` = advisor) and run `issuePasswords`. Each new password is written in the `password` column and the Execution log.

## Notes

- Advisors can only read and save their own progress. Admin-only actions (team overview, users, settings, special cases) are checked on the server.
- After 5 wrong passwords, a login is locked for 15 minutes.
- The gate logo is drawn to match the brand guide. Swap in the master SVG artwork when available.
- Quiz questions live in the page under "QUIZ BANK".
- Vercel is not needed any more. A page hosted outside Google cannot reach a script limited to "Anyone within The Financialist".

## Transcript button (Gemini)

The **Transcript** button reads a training transcript with Google Gemini and suggests which curriculum topics it covered. The person reviews the list and ticks the ones they agree with, on their own sheet.

1. Get a key at https://aistudio.google.com/apikey (Create API key).
2. In Apps Script: **Project Settings (gear) > Script Properties > Add script property**. Property `GEMINI_API_KEY`, value: the key. Save.
3. In the editor, pick **testGemini** and click **Run**. Approve the new permission (connecting to an external service). The log should say "the key works".
4. Deploy a New version.

Limits: 20 transcripts per person per day, PDFs up to 10 MB. The model defaults to `gemini-3.5-flash-lite`. To change it, add a Script Property `GEMINI_MODEL` with another model name.

## Editing the syllabus

Admins edit it on the site: **Curriculum tab > Edit syllabus**. They can add, reword, move, reorder and remove topics and modules.

- The first edit saves the whole syllabus to the **Settings** tab (key `syllabus`). From then on that copy is used for everyone, and changes to the syllabus in `web/index.html` no longer show on the live site.
- To go back to the syllabus in `web/index.html`, delete the `syllabus` row in the Settings tab.
- Every edit is logged in the **SyllabusLog** tab with the full version after it. To restore a version, copy its `syllabus` cell into the `syllabus` row of the Settings tab.
- Ticks belong to each topic's key (`k`), so rewording or moving a topic keeps them. New topics have no quiz questions until some are written in `web/index.html`.
