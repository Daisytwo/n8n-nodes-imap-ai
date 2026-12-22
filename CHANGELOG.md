# Changelog

## 1.3.2 — 2026-12-22

- **An Assistant can no longer move messages to the trash by a short folder name.** On servers with a folder prefix, `Trash` is the same folder as `INBOX.Trash`, but only the full path was refused. Different upper and lower case and folders inside the trash are refused as well. Read Only and Full Access work as before.
- **Remove Quotes** recognizes replies from Outlook in German and English ("Von: … Gesendet: … An: … Betreff: …", "-----Ursprüngliche Nachricht-----") and introductions that a mail program wrapped, such as those from Gmail.
- Update the bundled libraries, among them imapflow from 1.7.8 to 2.15.1 with many fixes for unusual server responses, interrupted downloads and OAuth2 sign-in. The package now contains 42 instead of 47 libraries.
- Options and output fields stay the same.

## 1.3.1 — 2026-12-16

- Correct `THIRD_PARTY_LICENSES.txt`: both `@zone-eu/mailsplit` entries showed the text of the EUPL, although the package uses the library under the MIT License.
- The build now stops if a license text does not match the stated license.
- Nodes, options and output stay the same.

## 1.3.0 — 2026-12-16

- **Include Sender Check** returns the SPF, DKIM and DMARC results of the receiving mail server as `senderCheck`. Forged results further down in the headers are ignored, and **Sender Check Server** limits the check to one server.
- **Include Unsubscribe Link** returns the link and address of the List-Unsubscribe header as `unsubscribe`. The node never opens them.
- Both options are available for all read operations and for version 2 triggers, also for messages above the size limit.
- **Create Missing Folder** on Move, Bulk Move and Copy creates the target folder first. It requires Full Access and is safe for parallel executions.
- All options are off by default. Existing nodes and triggers keep their output.

## 1.2.0 — 2026-12-16

- **Save Reply Draft** answers a message in its conversation, with the right recipients, subject and reply headers. It can reply to all and quotes the original text. It sends nothing and leaves the original unchanged.
- **Save Draft** and **Save Reply Draft** accept From, Cc, Bcc, attachments from binary fields and an HTML body under **Options**.
- Version 2 triggers can filter new messages by sender, recipient and subject under **Filters**. Skipped messages are not downloaded.
- All options are off by default. Existing nodes and triggers keep their output.

## 1.1.2 — 2026-12-16

- Bundle all third-party libraries into the package. It no longer installs dependencies of its own, so updating in a running n8n no longer fails with "The specified package could not be loaded" when a library moves to another folder. Version 1.1.1 still had this problem when updating from 0.4.0.
- List the bundled libraries and their licenses in `THIRD_PARTY_LICENSES.txt`.
- Nodes, options and output stay the same.

## 1.1.1 — 2026-12-16

- Fix the update from 1.0.x in a running n8n, which stopped with "The specified package could not be loaded". Version 1.1.0 declared `html-to-text` as a direct dependency. That moved its files, and a running n8n kept looking for them in the old folder. The package now uses the copy that belongs to Mailparser.

## 1.1.0 — 2026-12-16

- Version 2 triggers can return text, HTML, recipients and headers of new messages with **Include Body** and **Include Headers**. Oversized messages arrive as metadata, and a message that fails to load five times no longer holds back later ones.
- **One Execution per Item** starts a separate execution for every message or change. Messages that arrive together share one execution without it.
- **Links in HTML Text** drops image addresses or all link targets when HTML is converted to text. It applies to Get, Search, Get Latest, Get Thread, AI Compact and the trigger. With it, table cells no longer run together and headings are not turned into capitals.
- All options are off by default. Existing nodes and triggers keep their output.
- Declare `html-to-text`, which Mailparser already installs, as a direct dependency.

## 1.0.2 — 2026-12-15

- Read calendar text reported as US-ASCII as UTF-8 and fall back to the labelled encoding only if it is not valid UTF-8. Dovecot reports US-ASCII for invitations that declare no charset, so 1.0.1 garbled their umlauts without an error.
- Document and test the calendar approval workflow with CalDAV Pro 4.2.0.

## 1.0.1 — 2026-12-15

- Version 1 triggers emit metadata and a size warning for oversized messages and continue with subsequent arrivals. Network failures remain retryable.
- Decode calendar text using its MIME charset for meeting details and CalDAV. Preserve original bytes for ICS downloads.
- Explain common IMAP connection failures without logging server responses. Fetch envelopes only for new arrivals during change scans and process quoted replies line by line.
- Update ImapFlow, Mailparser and Nodemailer. Add regression tests, local IMAPS cases and a 90% line coverage threshold.
- Publish the tested archive with npm provenance from GitHub Actions on explicitly marked stable release merges or published GitHub releases.

## 1.0.0 — 2026-12-15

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
