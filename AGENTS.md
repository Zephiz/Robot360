# Robot360 project updates

Use the [new-chat guide](STARTING_PROMPT.md) to locate the right implementation. Use the [README roadmap](README.md#roadmap) for phase order, [PROGRESS](PROGRESS.md) for acceptance evidence and [FEATURES](FEATURES.md) for capabilities. Treat the vision, research and earlier handoffs as background. Follow the current request. Never infer an assignment from a proposal.

## Where files go

Nothing may exist on only one computer or cloud session. This applies to every model and tool.

- **Code goes to GitHub.** Push it before the session ends. Push unfinished work to a branch.
- **Everything else goes in `Sync_Workspace`**, the team's shared Google Drive folder. That includes recordings, maps, handoffs, experiments and temporary work. Don't leave the only copy in Downloads, Desktop, Temp or any other local folder.
- **Experiments and temporary work** go in `Sync_Workspace/tests/YYYY-MM-DD_short-name`, one folder each.
- **Only what can be downloaded or rebuilt automatically may stay local**, such as `node_modules`, caches, a working Git clone or a disposable test copy. Keep Git clones out of `Sync_Workspace`, because syncing can corrupt them.
- **This repository is public.** Keep private recordings, maps, site data and secrets out of it. Keep passwords, keys and login caches out of `Sync_Workspace` too, unless Hafiz put them there.
- **At the end of a session**, say where everything was saved and name anything that is still on only one computer. If you can't reach GitHub or `Sync_Workspace`, say so.

## Continuing work

When continuing the team's work, check the current branch, local changes, [README](README.md) and [acceptance status](PROGRESS.md). The team keeps a private `Robot360-Handoff.md` in its configured shared workspace. If available and authorized, read it for the latest field evidence and open questions. Check the current code and the user's latest decisions before acting.

For a configured team installation, `workspace.json` in `R360_HOME` (default `~/.robot360`) identifies the shared root. At the end of each meaningful change, review the README and the team handoff.

- Keep the public README accurate for setup, behavior, limitations and the next phase. Update PROGRESS.md when evidence changes. Distinguish simulation, browser checks and physical field tests.
- For team work with access to the existing shared handoff, re-read it before editing so a teammate's changes survive. Update it in place with the date, revision, what changed, checks, outstanding risks and next useful task. Replace superseded status instead of stacking dated summaries. Verify the saved copy. If unavailable, give the maintainer a short update to merge.
- For user-visible changes, add a short bullet under a dated heading in WHATS_NEW.md above the original version archive. The Wizard uses these bullets for the update summary.
- Keep the handoff and private data outside Git. Leave the original installation and its archive untouched. Follow the rules under How to work and the user's latest instructions for each change.

## How to work

- Plan before large changes; show the plan when a task changes how the workflow is operated.
- Cloud threads: branch from `main`, one pull request per thread, then merge it yourself without asking and report what changed or what problem you hit.
- Threads on the user's computer: `git pull` first; commit and push to `main` when the check passes.
- Targeted checks only: do not run checks for areas you did not touch. Run only the commands that actually cover your edits (for example `npx eslint <changed files>` + `npm run test:browser` for viewer/UI edits, `node --test test/<area>.test.mjs` for targeted logic, or skip tests for docs-only edits) and let GitHub CI run the full suite. Reserve the full `npm run check` for broad cross-cutting or pipeline changes (capture, import, processing, storage, recovery).
- Number every question to the user (`Q1`, `Q2`…) so each one can be answered by number.
- Done means evidence: the command run and its output, or a viewer screenshot. Decode-check every encode.
- Commit and push work in progress on long tasks.
- If something is missing (data, access, the robot), state exactly what in the first message and stop. Do not mock or guess robot behaviour.
- Follow Hafiz’s direct decisions over older AI summaries and assumptions.
