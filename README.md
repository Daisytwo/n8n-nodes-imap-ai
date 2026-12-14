# n8n-nodes-imap-ai

[Deutsch](README.de.md) · [Examples](examples) · [Changelog](CHANGELOG.md)

Search a mailbox, pass selected attachments to another node, or let an AI assistant read a short message preview. This self-hosted n8n package contains **IMAP (AI)** with 34 operations and **IMAP AI Trigger** with six event types.

## Start with a read-only workflow

1. Install the package in your self-hosted n8n instance. For a build from this branch, follow [Local development](#local-development).
2. Add **IMAP (AI)** and configure a credential. Start with **Read Only** and an allowed folder of `INBOX`.
3. Run **Mailbox → Test Connection**, then **Mailbox → List**. Use the exact returned path including delimiters.
4. Import [Find unread invoices](examples/search.json) and select the credential on each IMAP node. It looks for the German subject “Rechnung” and a PDF in the last seven calendar days. Edit those filters for your inbox.
5. The second node reads a short preview using the result's `mailbox`, `uid` and `uidValidity`. No read flag changes unless you explicitly enable Mark as Read and grant write access.

![Search for a PDF in n8n using a local GreenMail fixture](docs/search.png)

## Upgrading from 0.1.0

- **Review existing credentials before turning workflows back on.** Missing permissions default to Read Only. Select Assistant or Full Access explicitly for writes.
- **Delete Permanently** keeps the old `delete` operation identifier and requires explicit confirmation. For ordinary cleanup choose **Move to Trash**. Never configure a model to grant its own approval.
- Date fields accept calendar days in `YYYY-MM-DD`. Invalid dates and incompatible filters now fail the item. **Has Attachment** checks MIME parts. Large messages with no attachments no longer match on size alone.
- The certificate switch now says **Validate Server Certificate**. The stored `rejectUnauthorized` value keeps its meaning. The minimum TLS version is 1.2. Turning implicit TLS off requires STARTTLS.
- Connection and idle socket timeouts have separate settings. The default download budget is 25 MiB per input. The default maximum number of results is 250 per input.
- Folder and flag fields now use dropdowns. Use an expression for a custom value. Treat UIDVALIDITY as a string and use the destination UID after moving.

## Credentials

| Choice | Setup |
| --- | --- |
| Password or Access Token | Create an IMAP API credential with host, user and port. Use implicit TLS on 993 or STARTTLS on 143. Use a provider-approved password or a pre-issued XOAUTH2 token. Replace manual tokens when they expire. |
| Google OAuth2 | Register n8n's redirect URL with Google. Enter the client ID, secret and mailbox email, then connect. The credential requests offline access and the Gmail IMAP scope. |
| Microsoft OAuth2 | Register the n8n redirect URL on a compatible Microsoft application. Enable delegated IMAP access and offline access, enter the client details and mailbox email, then connect. |

The provider-specific types use n8n's OAuth2 storage. On an IMAP authentication rejection, the node asks n8n to refresh and retries once. Reconnect if consent has been revoked. In the credential dialog n8n may check OAuth authorization only. **Test Connection** verifies the actual IMAP connection.

| Access profile | Permitted operations |
| --- | --- |
| Read Only | Search, read, list, status, quota, downloads, invitations and trigger |
| Assistant | Also move, copy, archive, restore, change flags and save drafts |
| Full Access | Also move to Trash, append raw messages, manage folders and confirm permanent deletions |

**Allowed Folders** takes one exact path per line. Blank permits all. Restrictions apply to source and destination, additional search folders, lists and the trigger. Rename and folder deletion require an unrestricted Full Access credential because they can affect descendants. Use separate credentials for different scopes. An Assistant can move mail to permitted folders. Restrict its destinations explicitly when needed.

## Operations

Each group links to screenshots from the n8n editor with a test mailbox.

| Group | Operations |
| --- | --- |
| [Read](docs/read.png) | Search, Count, Get, Get Latest, Get Thread |
| [Organize](docs/move.png) | Move, Bulk Move, Copy, Archive, Move to Trash, Restore, Delete Permanently |
| [Flags and drafts](docs/write.png) | Flag, Unflag, Mark Read, Mark Unread, Bulk Mark Read, Save Draft, Append |
| [Mailbox](docs/folders.png) | List, Status, Quota, Test Connection, Create, Rename, Delete |
| [Download](docs/files.png) | List Attachments, Download Attachments, Download EML |
| [Calendar Invitation](docs/invites.png) | Extract Calendar Invitation, Extract ICS, Get Meeting Details, Detect Meeting Update, Detect Meeting Cancellation |

### Search and read

Filters are combined with AND. **OR Criteria** accepts a JSON array such as `[{"from":"accounts@example.org"},{"subject":"Invoice"}]`. **NOT Criteria** accepts a single object such as `{"subject":"Reminder"}`. Nested groups accept server-side criteria only. Use separate top-level attachment filters for file names, MIME types and wildcards such as `image/*`.

**Since** is inclusive and **Before** is exclusive. **Last Days** includes today in UTC. IMAP searches use calendar days. **Additional Folders** takes one path per line. Single-folder results use UID order. Multi-folder results use IMAP internal dates. **Offset** starts at zero and is applied after attachment matching. A mailbox can change between pages. **Count** ignores pagination and returns a single total.

**Get Thread** uses the message's Message-ID, In-Reply-To and References headers (up to 20 identifiers). Missing references can split a conversation. Header searches use the server's substring matching. Use the returned IDs to verify membership for sensitive workflows.

| Output format | Data |
| --- | --- |
| Standard | Envelope for Search, parsed body for Get. Headers can be fetched independently. |
| AI Compact | Addresses, subject, flags summarized as unread, attachment metadata and a preview. Prefers plain text, then converts HTML. Defaults to 500 characters. |
| Metadata Only | Envelope, flags, folder identity and MIME metadata without message source |
| Full | Parsed body, headers and attachment binaries |
| Raw EML | Original message in binary field `data` |

Quote and signature removal are heuristics. Text cleanup drops the original HTML. Standard body parsing and Full load complete messages. AI Compact downloads the selected text part and skips separate attachment parts. Download Attachments streams matching parts to binary fields `attachment_0`, `attachment_1` and so on. Actual storage depends on n8n's binary mode. An oversized download fails the item. MIME structure sizes may reflect encoded bytes. Named inline parts and calendar parts are included.

[See a compact result](docs/compact.png)

### Writes and retries

Use comma-separated UIDs from one folder for bulk operations. Include Expected UIDVALIDITY for messages selected earlier. Leave the special folder blank for server discovery or pick an explicit destination. Restore defaults to INBOX. Save Draft uses APPEND with the Draft flag. It sends no email.

The node checks UID existence before writes and reads back flags after changes. Permanent deletion requires UIDPLUS. A server without MOVE must support UIDPLUS and confirm the copy before the source is removed. Copy can return `status: "unconfirmed"` without a UID mapping. Check the destination before retrying. Multi-step operations may partially succeed. A removal confirms absence from the selected folder, not erasure across a provider's store.

## Trigger

[IMAP AI Trigger](docs/trigger.png) watches one or more exact folder paths, with a connection per folder. Choose **New Email**, **New Unread Email**, **New Attachment**, **Email Deleted**, **Flags Changed** or **Mailbox Changed**. Outputs contain a UID and folder identity. Use Get or Download for payloads.

IDLE wakes the watcher on changes and the periodic check catches missed notifications. Polling uses only the configured interval. Transient failures reconnect with backoff. On first activation and after a UIDVALIDITY change, the watcher baselines existing messages. Deleted, Flags Changed and Mailbox Changed compare snapshots, so their cost scales with folder size and intermediate changes may be coalesced.

The active workflow stores cursors in n8n node static data. Manual tests start fresh. Persistence depends on n8n saving the workflow state after successful execution. For downstream processing use an idempotency key such as account, folder, UIDVALIDITY and UID. Include the event and flag state when processing changes.

## Examples

- [Mail assistant](examples/assistant.json) provides separate search, read, folder and attachment tools. The write tools for move, star and trash are routed through human review in chat. Choose model and IMAP credentials after import. Give only the Trash tool Full Access if needed. Review mail content before sending it to a model.
- [CalDAV Pro](examples/calendar.json) extracts meeting data and filters for new, single invitations. Install [CalDAV Pro](https://github.com/Daisytwo/n8n-nodes-caldav-pro), choose a calendar and review the mapping before enabling Create. Compare `eventUid`, recurrence ID and sequence with stored events before applying changes or cancellations. The example never applies updates automatically.
- [Paperless-ngx](examples/paperless.json) selects PDFs and emits one item per file. Replace the example URL, select an HTTP Header Auth credential, and review the document destination before enabling upload.

The example workflows are inactive. External calendar creation and document upload are disabled. The red credential markers in the imported assistant disappear after you choose credentials.

![Seven IMAP tools with a separate human review step for writes](docs/assistant.png)

## Local development

```sh
git clone https://github.com/Daisytwo/n8n-nodes-imap-ai.git
cd n8n-nodes-imap-ai
npm ci
npm run build
npm run lint
npm test
npm run check:package
npm pack
```

Install the resulting tarball into the `nodes` directory in a disposable self-hosted n8n user folder and restart n8n. Use the same Node.js runtime as the target instance. The CI matrix builds against 1.x and 2.x versions of n8n-workflow.

For an isolated IMAPS test, use Java 21 and download [GreenMail standalone 2.1.3](https://repo.maven.apache.org/maven2/com/icegreen/greenmail-standalone/2.1.3/greenmail-standalone-2.1.3.jar) as `greenmail.jar` in this directory. Run `npm run test:imap` after build. The script checks the jar checksum, starts a loopback test server on ports 3993 and 8080 and stops it on exit. Use free ports and disposable fixtures.

For release automation, set up npm trusted publishing for `Daisytwo/n8n-nodes-imap-ai` with the workflow `publish.yml`. A published GitHub Release tagged `v<package version>` runs verification before publishing with provenance. A normal push or pull request does not publish.

MIT · [License](LICENSE)
