# OwnWard Advisor Training

The OwnWard home loan advisor training site: the syllabus (admins can edit it on the site) plus special cases and a glossary, progress tracking, a 20 to 25 question quiz with worked answers, PDF reports with weakest topics and feedback, and admin tools (team overview, users, settings, Training Drive link).

## Files

- `web/index.html`: the whole site in one file, no build step. Opened anywhere other than the Google web app, it runs in **demo mode** with Admin and Advisor demo logins, saved in the browser only.
- `apps-script/Code.gs`: the Google Apps Script backend. It stores logins, progress, special cases, settings, a login log and a progress summary in the "Training login sheets" Google Sheet.
- `apps-script/Index.html`: a copy of `web/index.html`, served by the Apps Script web app.
- `DEPLOY.md`: setup steps for the Sheet, the script and the web app.

## Where it runs

- **Live site with real logins:** the Apps Script web app link, limited to `@thefinancialist.co` Google accounts.
- **Demo site:** Vercel, with root directory `web`. It shows every feature with demo data and is not connected to the Sheet.

Only `@thefinancialist.co` emails can sign up or sign in on the live site.
