# Changelog

## 1.0.0-rc.1 — Unreleased

- Restore the published npm name `n8n-nodes-imap-agent` across metadata, workflow examples and release checks. Keep the GitHub repository name.
- Preserve node version 1 for 0.4.0 workflows, including UID sequences, trigger filters and progress, attachment size filters and manual samples. New nodes use version 2.
- Credentials without a profile default to Read Only. Review write permissions and explicitly confirm permanent deletion before activation.
- Prepare CalDAV Sync groups each UID with its detached instances and time zones.
- Replace the single-event draft with a per-invitation review workflow for CalDAV Pro 4.1.0. It handles create, update and cancellation after approval and routes conflicts and duplicates to a separate branch.
- Test both nodes together against disposable GreenMail and Radicale servers. Only a published release starts npm publishing. Prereleases use the next tag.

## 0.4.0 — Published on npm

- Compatibility baseline for the 19 action operations, IMAP Trigger and `imapApi` credentials in [n8n-nodes-imap-agent](https://www.npmjs.com/package/n8n-nodes-imap-agent/v/0.4.0).

## 0.2.0 — Development snapshot

### Migration

- Credentials without a profile default to Read Only. Review write workflows before enabling them.
- Explicit confirmation is required for permanent message and folder deletion. Permanent message removal requires UIDPLUS.
- Minimum TLS 1.2, required STARTTLS on non-implicit connections and separate connection and socket timeouts.
- Strict calendar-date filters, MIME-based attachment matching and configurable limits.

### Added

- IMAP AI Trigger with six event types, IDLE, polling, reconnect and per-folder cursors.
- Google and Microsoft OAuth2 credential types, folder lists, flag options and connection testing.
- Search pagination, additional folders, relative dates, headers, boolean conditions, count and thread lookup.
- Compact, metadata, full and raw output, streamed downloads, drafts, bulk actions, trash, restore and calendar parsing.
- Four importable examples, multilingual documentation, editor screenshots, unit and GreenMail tests, CI and release workflow.

### Fixed

- A failed expunge can no longer produce a successful deletion response.
- Search output follows requested order, includes headers independently of the body and links each result to its input.
- Read-state changes report the resulting flags. Large identifiers and UID maps serialize into JSON.
- Updated project links, codex metadata and asset packaging.

## 0.1.0

Initial version with 19 email, mailbox and download operations.
