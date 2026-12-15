# Standing instructions: git sync

- At the start of every session, run `git pull --rebase` before doing anything else.

- If the pull fails (conflicts, dirty tree), stop and tell the user. Do not force anything.

- Push from time to time during the session: after each finished feature or fix, commit and `git push`.

- At the end of every session, commit pending work and `git push`.

- Never force-push. Never push to `main` unless the user says so; stay on the current branch.

- Never commit secrets: keys, keystores, key.properties, .env files.

- Before pushing, show the user a one-line summary of what is going out.
