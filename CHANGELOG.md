# Changelog

## 1.5.0 — 2026-12-31

New nodes use node version 4, new triggers still version 3. Saved nodes of versions 1 to 3 keep their fields and, apart from the fixes below, their output. The [README](README.md#node-versions) compares the versions.

### New in node version 4

- **With the new default, a change can no longer hit an email in another folder.** Mailbox, UID and UIDVALIDITY now belong together, because the same UID exists in every folder and some servers give several folders the same UIDVALIDITY. Before, Move and other operations changed another email without an error if only the UID was taken from a search and the mailbox stayed on INBOX.
- **Use Email from Previous Step** is the default of all operations on given emails: Move, Copy, Archive, Restore, Move to Trash, Delete Permanently, all flags, reply drafts and both bulk operations, and also reading, downloads and invitations. If a detail is missing in any input item, the node stops before the first change.
- **Enter Manually** is still possible, also with expressions. No field has a default anymore, and changes require all three. If they name the email of the input item, its mailbox and Message-ID have to fit as well. Otherwise, only the optional field **Message ID** reveals a wrong folder or account with the same numbers.
- A Message-ID in the input is compared with the email on the server, which also reveals a wrong account. All reading operations now return it, even in the short preview.
- **Bulk Move** and **Bulk Mark Read** take all emails of the input, also from several folders. They check all emails and target folders before the first change. An email in several input items is only changed once, and the node stops if they name two targets for it.
- If a node stops after some emails were already changed, the error tells how many.
- The output of a change names the email where it is now, so that the next step continues with the same one.
- **Output** replaces Output Format, Include Body and Include Attachments. Search and Get Latest return a short preview by default.
- As a tool of an AI agent, the node has no previous step. The model has to name all three details for a change, and can add the Message-ID.

### Fixed in all node versions

- **Files without a name are no longer overlooked.** An invoice whose sender did not name the PDF was missing in New Email with Attachments, the search filters for files, file lists and Download Attachments. These files come after all others, so that `attachment_0` is still the same file in existing workflows. Embedded images, digital signatures and other versions of the text still need a name to be listed.
- **Every part number that Get returns works in Download Attachments**, also for embedded images without a name. A forwarded message that is embedded in the text and consists of a single file is the only exception.
- **Attachments are decoded even if the server returns a wrong header for a part inside of another one.** Before, the downloaded file contained only its Base64 text.
- **The trigger no longer skips emails if the inbox is written differently than before**, for example INBOX instead of Inbox.
- **Save Reply Draft** saves exactly the recipients that its output names. A repeated address in Cc or Bcc was saved twice, and a group now becomes its single addresses.

### Changed in all node versions

- Clearer names and explanations, for example **Only Unread** instead of Only Unseen, **Short Preview (AI Compact)** and **New Email with Attachments**. Values in saved workflows stay the same.
- The folders for archive, trash and drafts start with **Automatic** instead of an empty field marked in red.
- Options that have no effect with the selected output are no longer offered. Removing them from saved nodes does not change the output.
- The forms can be translated. There is no translation yet.

### Examples

- New quick start in English and German that works with any inbox containing at least one email.
- **Find unread invoices** now downloads the PDF files of the emails it finds. The tools of the mail assistant no longer assume the inbox for changes.

## 1.4.1 — 2026-12-30

- **New Unread Email no longer reports a message that was already read** if the server repeatedly fails to deliver its sender and subject. The trigger now asks for the read status alone. An unread message arrives with its `flags` and `skipReason: "unreadable"`. If the status stays unknown as well, the message only appears in the log.
- Options and output fields stay the same.

## 1.4.0 — 2026-12-29

New nodes use node version 3. Saved nodes keep their version and the format of their output. The [README](README.md#node-versions) compares the versions.

### Fixed in all node versions

- **A hostile HTML message can no longer crash n8n.** Deeply nested quotes, lists or links took minutes and gigabytes to convert, and a trigger with Include Body met the same message again after every restart. Above a limit, the text is now returned without layout.
- **HTML messages with a file or an embedded image have a text again.** `textPlain` was missing, and with Remove HTML, Remove Quotes, Remove Signature or Maximum Text Length there was no content at all.
- **A message that cannot be loaded or evaluated no longer blocks a trigger.** The activation goes on, and the message arrives after about a minute with `skipReason: "unreadable"`. This now also covers its envelope, its headers and version 1 triggers. While the server delivers no message at all, the trigger waits and skips nothing. A message that was moved away in the meantime arrives at once with `skipReason: "removed"`.
- **Expected UIDVALIDITY** also protects Bulk Move and Bulk Mark Read. The field was hidden there and its value ignored.
- **AI Compact** and the quote in a reply draft are no longer empty if the plain text version of a message is blank, and no longer consist of the footer only if a separate one follows the HTML.
- **A lasting outage of a trigger is reported once** as a failed execution, which also starts the error workflow. Before, there was one line in the log. After a refused login, the trigger waits longer before it tries again.
- A refused login is tried once and no longer again for every item with Continue on Fail.
- New mail is reported within a second instead of up to 15 seconds if it arrives right after a check. In polling mode, it no longer waits for the second check on some servers.
- Messages skipped by a trigger filter stay skipped after the filter was changed, as the README promised. This applies from the first activation with this version on.
- A search no longer fails if a message is moved or deleted in the meantime.
- **Include Headers** of the trigger no longer downloads the whole message, and also works above the size limit. `size` in `attachments` is then the transfer size.
- **Archive** works in Gmail without choosing a folder. It moves to All Mail.
- Drafts no longer appear as unread. The output of **Save Reply Draft** also contains the addresses entered under Cc and Bcc.
- Errors name a missing folder or message instead of "Command failed" or "Cannot verify all message sizes", and otherwise contain the answer of the server.
- `Inbox` under Allowed Folders permits `INBOX`, and naming the inbox twice no longer counts or watches it twice.
- Attachment filters accept `*/*`, surrounding spaces and umlauts composed of two characters.
- Shortened text no longer ends with half an emoji, which some programs reject as invalid JSON.
- Calendar events with a duration end at the right time if the clock changes in between. An invitation with an extreme duration or thousands of entries no longer blocks n8n.
- Text no longer contains the data of images embedded in the HTML. The members of address groups are listed. An unreadable date is left out instead of being replaced by the current time.

### New in node version 3

- `headers` contains the plain text of every header in all outputs.
- `textHtml` keeps references to embedded images instead of their data. A message with a logo of 200 KB shrinks from 267 KB to 1 KB of JSON.
- Images inside the HTML text, such as a logo in a signature, no longer count as attachments.
- **Get Thread** also finds your own replies in the sent folder.

### Added

- **Embed Images in HTML**, **Ignore Embedded Images** and **Include Sent Folder** set these points for a single node, also in older versions.
- **Part Number** downloads single attachments. All outputs list it as `part` and mark images inside the HTML text with `embedded`.
- Calendar events contain `startUtc` and `endUtc`, also for the time zone names of Outlook.
- The Microsoft credential has a **Tenant** for applications of a single organization.
- **AI Compact** needs far fewer requests: 11 instead of 110 for 50 messages. It loads only the beginning of long messages.

### Maintenance

- Update the bundled libraries, among them mailparser and domutils with fixes for hostile messages.
- Dependabot proposes updates, and a weekly workflow checks the bundled libraries for known vulnerabilities (`npm run check:audit`).
- The README explains `N8N_UNVERIFIED_PACKAGES_ENABLED`, which future versions of n8n need to install this package.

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
