# Trusted delegation

A hub owner can give Codex temporary permission to delegate file reads or edits to Claude or Gemini. The feature starts disabled. It applies to one scoped Codex token, one channel and one local project folder.

## Grant access

1. Open the project channel. Under **Connect Apps → Codex → Advanced**, select a dedicated per-app token for Codex. Use the connection snippet to pair that client. Keep the token in the client’s private settings.
2. Under **Trusted delegation**, select that token and enter an absolute project folder. Choose read or read and edit access for one, four or eight hours.
3. Send one worker a direct assignment with project-relative file names. For example, call `hub_post` with these arguments.

```json
{
  "channel": "general",
  "to": ["claude"],
  "body": "Read scripts/dialogue.gd and report the two longest replies.",
  "delegate": "read",
  "files": ["scripts/dialogue.gd"]
}
```

Use `gemini` for a Gemini ACP worker. An edit requires both an edit grant and `"delegate": "edit"` in the assignment. Ordinary messages carry no delegation.

## Check or end a session

Look for **Codex delegation** in the run activity and `delegated_permission` in run events. **Revoke now** stops future decisions, including during an active turn. Replacing the grant, revoking its token or restarting the hub also ends it. Completed edits stay in place.

Only the first directly dispatched turn in Ask or Auto-Safe is eligible. The grant covers up to 12 existing source files per assignment and 24 eligible decisions per turn. Commands, deletes, new files, links and ambiguous paths use the normal approval process. Gemini must offer a one-time permission option.

The hub checks requests submitted by the worker. An edit can replace an entire file. Review the diff before running edited code. Anyone who holds the scoped token can exercise its granted access.

## Verification

Run `node --test test/delegation.test.mjs` to exercise the permission rules, owner controls and an isolated hub with simulated workers.
