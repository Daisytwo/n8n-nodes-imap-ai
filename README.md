# n8n-nodes-imap-agent

[Deutsch](README.de.md) · [Examples](examples) · [Changelog](CHANGELOG.md)

Search a mailbox, pass selected attachments to another node, or let an AI assistant read a short message preview. This self-hosted n8n package contains **IMAP (AI)** with 36 operations and **IMAP AI Trigger** with six event types.

**Installation** · For version **1.5.0**, enter [n8n-nodes-imap-agent](https://www.npmjs.com/package/n8n-nodes-imap-agent) under **Settings → Community Nodes** in n8n. The GitHub repository is called `n8n-nodes-imap-ai`. If you already use version 0.4.0, read the [upgrade notes](#upgrading-from-npm-040) first.

n8n has announced that it will only install unverified community packages on request. This package is one of them. Set the environment variable `N8N_UNVERIFIED_PACKAGES_ENABLED=true` so that installing and updating it keeps working.

## Start with a read-only workflow

1. Install the package in your self-hosted n8n instance. For a build from this branch, follow [Local development](#local-development).
2. Add **IMAP (AI)** and configure a credential. Start with **Read Only** and an allowed folder of `INBOX`.
3. Import [Read your first email](examples/quick-start.json), select your credential and run the workflow. It shows the latest message in the inbox with a short preview. All it needs is an inbox with at least one email.
4. Then import [Find unread invoices](examples/search.json). The first node finds unread messages of the last seven calendar days with the German subject “Rechnung” and a PDF. The second one downloads only the PDF files of these messages. Edit the filters for your inbox.
5. If something does not work, run **Mailbox → Test Connection**. **Mailbox → List** returns the exact folder paths.

Both examples only need **Read Only** and leave your messages unread.

![Search for unread invoices with a PDF in a test mailbox](docs/search.png)

## Node versions

The node version is independent of the package version. Saved nodes keep their version and thereby their fields and their output. New nodes use version 4, new triggers version 3. To use a new version in an existing workflow, add the node again.

### Version 4

**Version 4 only changes an email if its mailbox, UID and UIDVALIDITY are known together.** The same UID exists in every folder, and some servers also give several folders the same UIDVALIDITY. Older versions can therefore move or delete a wrong email if the selected folder does not belong to the UID.

| | Versions 1 to 3 | Version 4 |
| --- | --- | --- |
| Choosing the email | Three separate fields. **Mailbox** starts with INBOX, **Expected UIDVALIDITY** is optional. | **Use Email from Previous Step** takes all three from the same input item. **Enter Manually** is the alternative. |
| Missing or contradictory details | The node continues with the defaults | The node stops before it changes anything |
| Bulk Move and Bulk Mark Read | UIDs of one folder, separated by commas | All emails of the input, also from several folders |
| Output after a change | Names the old place of the email | Names the new place, so that the next step finds the same email |
| Extent of the output | **Output Format**, **Include Body** and **Include Attachments** in the options | A single field **Output** |

### Version 3

| | Versions 1 and 2 | From version 3 on |
| --- | --- | --- |
| `headers` | Text, JSON as text or an object, depending on the output | Always text as in the message. Repeated headers such as Received are listed line by line. |
| Images in `textHtml` | Embedded as data, which makes the output much larger | A reference such as `cid:logo` |
| Embedded images, such as a logo in a signature | Count as attachments | Do not count as attachments for New Email with Attachments, the attachment filters of the search and `hasAttachments` |
| Get Thread | Searches the selected folder | Also searches the sent folder |

The options **Embed Images in HTML**, **Ignore Embedded Images** and **Include Sent Folder** change the last three points for a single node.

## Upgrading from npm 0.4.0

Back up workflows and credentials, then test the upgrade in a separate instance. Workflows using `n8n-nodes-imap-agent.imap`, `.imapTool` and `.imapTrigger` keep their type IDs, node version 1 and `imapApi` credentials.

- Version 1 keeps the `uids` field for move, copy, delete and flag operations. Lists and ascending ranges such as `1,3:5` and `10:*` resolve to existing messages before the write. The credential limit applies. Results retain `uids` as a string and `requestedCount` as a number or `null` for wildcards.
- Version 1 triggers retain the folder, event selection, filters, manual sample and download options. The saved `lastUidNext` resumes processing when UIDVALIDITY matches. Check the original folder and account before activation. Flag and removal events now describe observed changes by UID and may lack transient server fields such as `seq`.
- Version 1 attachment downloads filter by decoded size and parse the message within the credential budget. From version 2 on, the node streams selected parts. Test large files before upgrading.
- If you tested a previous GitHub build under the repository name, reimport these examples or add those nodes again. Check credentials and expressions before enabling the workflow.

### Permissions and behavior

- **Review existing credentials before turning workflows back on.** Missing permissions default to Read Only. Select Assistant or Full Access explicitly for writes.
- **Delete Permanently** keeps the old `delete` operation identifier and requires explicit confirmation. For ordinary cleanup choose **Move to Trash**. Never configure a model to grant its own approval.
- Date fields accept calendar days in `YYYY-MM-DD`. Invalid dates and incompatible filters now fail the item. **Has Attachment** checks MIME parts. Large messages with no attachments no longer match on size alone.
- The certificate switch now says **Validate Server Certificate**. The stored `rejectUnauthorized` value keeps its meaning. The minimum TLS version is 1.2. Turning implicit TLS off requires STARTTLS.
- Connection and idle socket timeouts have separate settings. The default download budget is 25 MiB per input. The default maximum number of results is 250 per input.
- Folder and flag fields now use dropdowns. Use an expression for a custom value. Treat UIDVALIDITY as a string and use the destination UID after moving. [Version 4](#version-4) takes care of both.

## Credentials

| Choice | Setup |
| --- | --- |
| Password or Access Token | Create an IMAP API credential with host, user and port. Use implicit TLS on 993 or STARTTLS on 143. Use a provider-approved password or a pre-issued XOAUTH2 token. Replace manual tokens when they expire. |
| Google OAuth2 | Register n8n's redirect URL with Google. Enter the client ID, secret and mailbox email, then connect. The credential requests offline access and the Gmail IMAP scope. |
| Microsoft OAuth2 | Register the n8n redirect URL on a compatible Microsoft application. Enable delegated IMAP access and offline access, enter the client details and mailbox email, then connect. If the application belongs to a single organization, enter its directory ID or domain under **Tenant**. Otherwise keep `common`. |

The provider-specific types use n8n's OAuth2 storage. On an IMAP authentication rejection, the node asks n8n to refresh and retries once. This requires n8n 1.119 or later. Reconnect if consent has been revoked. In the credential dialog n8n may check OAuth authorization only. **Test Connection** verifies the actual IMAP connection.

| Access profile | Permitted operations |
| --- | --- |
| Read Only | Search, read, list, status, quota, downloads, invitations and trigger |
| Assistant | Also move, copy, archive, restore, change flags and save drafts |
| Full Access | Also move to Trash, append raw messages, manage folders and confirm permanent deletions |

**Allowed Folders** takes one exact path per line. Blank permits all. Only the inbox can be written in upper or lower case. Restrictions apply to source and destination, additional search folders, lists and the trigger. Rename and folder deletion require an unrestricted Full Access credential because they can affect descendants. Use separate credentials for different scopes. An Assistant can move mail to permitted folders, but not to the trash or a folder inside it. Restrict its destinations explicitly when needed.

## Operations

Each group links to screenshots from the n8n editor with a test mailbox.

| Group | Operations |
| --- | --- |
| [Read](docs/read.png) | Search, Count, Get, Get Latest, Get Thread |
| [Organize](docs/move.png) | Move, Bulk Move, Copy, Archive, Move to Trash, Restore, Delete Permanently |
| [Flags and drafts](docs/write.png) | Flag, Unflag, Mark Read, Mark Unread, Bulk Mark Read, Save Draft, Save Reply Draft, Append |
| [Mailbox](docs/folders.png) | List, Status, Quota, Test Connection, Create, Rename, Delete |
| [Download](docs/files.png) | List Attachments, Download Attachments, Download EML |
| [Calendar Invitation](docs/invites.png) | Extract Calendar Invitation, Extract ICS, Get Meeting Details, Detect Meeting Update, Detect Meeting Cancellation, Prepare CalDAV Sync |

### Search and read

Filters are combined with AND. **OR Criteria** accepts a JSON array such as `[{"from":"accounts@example.org"},{"subject":"Invoice"}]`. **NOT Criteria** accepts a single object such as `{"subject":"Reminder"}`. Nested groups accept server-side criteria only. Use separate top-level attachment filters for file names, MIME types and wildcards such as `image/*`. **Ignore Embedded Images** decides whether they also match images inside the HTML text, such as a logo in a signature. The option also applies to `hasAttachments` in the preview.

**Since** is inclusive and **Before** is exclusive. **Last Days** includes today in UTC. IMAP searches use calendar days. **Additional Folders** takes one path per line. Single-folder results use UID order. Multi-folder results use IMAP internal dates. **Offset** starts at zero and is applied after attachment matching. A mailbox can change between pages. **Count** ignores pagination and returns a single total. A message that is moved or deleted after the search is left out of the output.

**Get Thread** uses the message's Message-ID, In-Reply-To and References headers (up to 20 identifiers). Missing references can split a conversation. Header searches use the server's substring matching. Use the returned IDs to verify membership for sensitive workflows. **Include Sent Folder** also finds your own replies if the server marks its sent folder and the credential permits it.

The field **Output** decides what you get for each email. Up to version 3, it is called **Output Format** and belongs to the options:

| Output | Up to version 3 | Result |
| --- | --- | --- |
| [Short Preview](docs/compact.png) | Short Preview (AI Compact) | Sender, subject, file list and the first 500 characters of the text. Prefers plain text, then converts HTML. The preview is created in your n8n without any AI service. Of a long text, only as much as needed is loaded. |
| Details Only | Metadata Only | Sender, recipients, subject, date, flags and file list. `attachments` has the number `part` of each file, and `embedded: true` for images inside the HTML text. |
| Details and Text | Standard with **Include Body**, for Get without it | Also text and HTML. Without Include Body, Standard returns no text for Search and Get Latest. |
| Everything with Files | Full | Also all headers and the attached files as binary data |
| Original Message (EML) | Raw EML | The unchanged message in the binary field `data` |

The search filters for files only select the emails. You still get all files of a matching email. If you only need the PDF files, use **Download Attachments** with its **Attachment Filter**. The options only show what makes a difference for the selected output.

**Links in HTML Text** controls how HTML becomes text when the sender included no plain text. The default keeps every address. **Keep Links Only** drops image addresses, **Remove All Links** drops link targets too. Both keep the wording, put a space between table cells and no longer turn headings into capitals. A plain text part from the sender is never changed, unless it is blank. Then the HTML is converted.

If the HTML is extremely large or deeply nested, the node returns its text without layout. This way a hostile message cannot crash n8n.

**Remove Quotes** drops lines starting with `>` and everything below the introduction of a previous message, as Gmail, Thunderbird and Outlook write it in English and German. A message that starts with the header lines of Outlook is kept as forwarded content. Quote and signature removal are heuristics. Text cleanup drops the original HTML if the message has any text. Details and Text and Everything with Files load complete messages. Short Preview downloads the selected text part and skips separate attachment parts. Download Attachments streams matching parts to binary fields `attachment_0`, `attachment_1` and so on. **Part Number** selects them by their `part`, separated by commas. Actual storage depends on n8n's binary mode. An oversized download fails the item. MIME structure sizes may reflect encoded bytes.

**Whatever a mail program shows as an attachment counts as a file.** This includes calendar invitations and files without a name, for example a PDF that the sender did not name. Files without a name come after all others in the list, and a filter by name does not find them. Images inside the HTML text and digital signatures are only listed if they have a name. Otherwise, download them by their number, which Get returns with **Everything with Files**.

### Sender check and unsubscribe link

Both are available under **Options** of the read operations and of the trigger from node version 2 on. They only need the headers, so the trigger also returns them for messages above the size limit.

**Include Sender Check** adds `senderCheck` with the results your mail server noted when it received the message:

```json
{ "server": "mx.example.org", "spf": "pass", "dkim": "pass", "dmarc": "pass" }
```

- `dmarc` tells whether the visible sender domain is genuine. SPF or DKIM alone can pass for a different domain.
- A missing result is `null`. Treat it as unknown, not as passed. A pass confirms the domain, not good intentions.
- Senders can add forged results. The node only uses the topmost ones, plus results of the same server up to the next Received header. If your own server adds none, a forged result can still be the topmost. Compare `server` with your provider's server, or enter it under **Sender Check Server** to ignore all others.

**Include Unsubscribe Link** adds `unsubscribe` with `url`, `mailto` and `oneClick`, or `null` if the message has no List-Unsubscribe header. `oneClick` means that the sender accepts a POST request with `List-Unsubscribe=One-Click` at `url`. The node never opens the address. Unsubscribing tells the sender that your address is in use, so only do it for senders you know.

### Writes and retries

**Use Email from Previous Step** is the default of all operations on given emails, also for reading, downloads and invitations. Connect the node to the search, the trigger or another IMAP node. **Email from Input** shows which email is meant even before you run the node.

![Choosing the email from the previous step, by hand and with missing details](docs/email.png)

- **All details come from the same input item.** If `mailbox`, `uid` or `uidValidity` is missing, the node stops. With several input items, it checks all of them first and changes nothing until then.
- **If the input has a Message-ID, it is compared.** This also reveals a wrong account that has the same folder with the same numbers. If the Message-ID is missing or the same in both accounts, the node cannot tell them apart. The trigger returns it for new emails, and version 4 for every email except after Save Draft, Save Reply Draft and Append.
- **If a node in between drops the fields,** select **Enter Manually** and take them with expressions such as `{{ $('Search').item.json.mailbox }}`. Mailbox, UID and UIDVALIDITY are required for changes. Mailbox and UID are enough for reading, but then a mix-up stays unnoticed. Take the **Message ID** as well. Without it, the node only notices a wrong folder or a wrong account with the same numbers if the input names the same email.
- **Bulk Move** and **Bulk Mark Read** handle all input items together, with one request per folder and target. They check all emails and target folders before the first change. An email that the input names several times is only changed once. If the input has two different targets for the same email, the node stops. **Maximum Results per Input** of the credential is the limit.
- **The output names the email where it is now,** and its old place in `source`. After **Copy**, it is still the original, and `copy` names the copy. If the server does not tell the new UID, it is missing, and a following step stops.
- **As a tool of an AI agent,** there is no previous step. The model has to name all three details for a change. Let it copy the Message-ID as well, as in the [mail assistant](examples/assistant.json).

**With several input items, an error can occur after earlier emails were already changed.** IMAP cannot undo changes. When an error is noticed depends on the operation:

| Error | Move, Delete and other single operations | Bulk Move and Bulk Mark Read |
| --- | --- | --- |
| Mailbox, UID or UIDVALIDITY missing in an input item | before the first change | before the first change |
| Email gone, wrong Message-ID, target folder missing | only at the item concerned | before the first change |
| Lost connection, missing permission, full mailbox, changes by other programs | during the change | during the change |

If the node stops, the error tells how many emails were already changed. With **Continue on Fail**, only the input items concerned return an error, and the others go on.

In versions 1 to 3, you enter mailbox and UID separately, and for bulk operations comma-separated UIDs of one folder. There, **Expected UIDVALIDITY** protects against outdated UIDs, but not against a wrong folder with the same numbers.

**Automatic** uses the folder that the server marks as archive, drafts or trash. You can also pick another destination. In Gmail, **Archive** moves to All Mail. Restore defaults to INBOX.

**Create Missing Folder** on Move, Bulk Move and Copy creates the target folder if it does not exist. Use an expression in **Target Folder** for a new name. Creating a folder requires Full Access, and **Allowed Folders** still applies. With an Assistant credential the option works for existing folders only. The output contains `folderCreated`. Executions that run in parallel can use the same new folder.

Save Draft and Save Reply Draft use APPEND with the Draft flag. They send no email, and the drafts count as read.

After a refused login, the node does not try again for the remaining items, even with **Continue on Fail**. It reports the error for each of them. This keeps the provider from locking the account.

The node checks UID existence before writes and reads back flags after changes. Permanent deletion requires UIDPLUS. A server without MOVE must support UIDPLUS and confirm the copy before the source is removed. Copy can return `status: "unconfirmed"` without a UID mapping. Check the destination before retrying. Multi-step operations may partially succeed. A removal confirms absence from the selected folder, not erasure across a provider's store.

### Reply drafts

**Save Reply Draft** answers the selected message and saves the result in the Drafts folder, or in a folder you choose. Your mail program shows it in the same conversation.

- The draft goes to Reply-To or the sender. If you answer a message of your own, it goes to that message's recipients.
- **Reply to All** adds the other recipients as Cc. Your own address is left out if it is the user of the credential or set as **From**. Set **From** when you use an alias.
- **Quote Original Message** adds the original text below yours and is on by default. HTML messages are quoted as text, without pictures or markup.
- **Options** add From, Cc, Bcc, attachments from input binary fields and an HTML body. They also apply to **Save Draft**.
- The output lists exactly the recipients of the draft in `to`, `cc` and `bcc`. Repeated addresses are left out, and a group becomes its single addresses.

The original message stays unchanged and is not marked as answered, because nothing has been sent yet. Attachments of the original are not copied.

## Trigger

**Node version 1 triggers** · When fetching bodies, headers or attachments exceeds the message limit, the trigger emits metadata with `contentSkipped: true`, `skipReason: "sizeLimitExceeded"` and `maxBytes`. Check `{{ $json.contentSkipped === true }}` in an IF node before processing content. Later messages continue normally. Connection failures still trigger a retry.

**Calendar invitations** · Parsing uses the MIME part's declared charset and defaults to UTF-8, also when the server reports US-ASCII for a part that declares none. Unsupported or invalid encodings stop parsing that invitation. **Extract ICS** preserves the original bytes. `start` and `end` are local times in the zone given as `timezone`. `startUtc` and `endUtc` are the same moments in UTC, also for the zone names of Outlook such as "W. Europe Standard Time". They are missing for all-day events and for times without a zone.

[IMAP AI Trigger](docs/trigger.png) watches one or more exact folder paths, with a connection per folder. Choose **New Email**, **New Unread Email**, **New Email with Attachments**, **Email Deleted**, **Flags Changed** or **Mailbox Changed**. The output contains mailbox, UID and UIDVALIDITY, so a connected IMAP node can continue with the same email. Use Get or Download for payloads, or add the message under **Options**.

| Trigger option (from node version 2 on) | Effect |
| --- | --- |
| Include Body | Adds text, HTML, recipients and date to each new message. Reading does not mark it as read. |
| Include Headers | Adds all message headers. Without Include Body, the trigger does not download the whole message for them. |
| Include Sender Check, Include Unsubscribe Link | See [sender check and unsubscribe link](#sender-check-and-unsubscribe-link) |
| Links in HTML Text | See [output formats](#search-and-read) |
| Embed Images in HTML, Ignore Embedded Images | See [version 3](#version-3). The second one applies to New Email with Attachments. |
| One Execution per Item | Starts a separate execution for every message or change. Without it, messages that arrive together share one execution. |

**Filters** start the workflow only for matching new messages. **From Contains**, **Recipient Contains** (To and Cc) and **Subject Contains** take one value per line, and any of them is enough. If you add more than one field, all of them must match. Case does not matter. Skipped messages are not downloaded and are not reported later if you change the filter. If you change it while the workflow is inactive, messages that arrive in the meantime are only reported if they match the old and the new filter. Filters apply to New Email, New Unread Email and New Email with Attachments.

Separate executions can run in parallel. Make steps such as creating a folder safe to repeat, and limit concurrency in n8n if a backlog could start many at once.

A message above the credential's size limit arrives with its metadata, `contentSkipped: true` and `skipReason: "sizeLimitExceeded"`. The headers are included nevertheless if you selected them. If a message cannot be loaded or evaluated five times in a row, it arrives after about a minute with `skipReason: "unreadable"` so that later messages are not held back. Before loading it for the last time, the trigger checks with another message of the folder whether the server delivers anything at all. So it skips nothing during a general outage. If the folder contains no other readable message, the trigger keeps trying to load it. It processes the message as soon as it becomes readable, even if no new mail arrives. If it stays unreadable, the trigger waits for another readable message before skipping its content. If there is a filter and even the sender and subject are missing, it only appears in the log. **New Unread Email** then asks for the read status alone and skips messages that were read. If the status stays unknown for about another minute, the message only appears in the log as well. `skipReason: "removed"` means that the message had already been moved or deleted. Check `{{ $json.contentSkipped === true }}` before processing content.

IDLE wakes the watcher on changes and the periodic check catches missed notifications. Polling uses only the configured interval. Transient failures reconnect with backoff.

If an outage lasts longer than five minutes, or if the server refuses the login three times, the trigger saves one failed execution, which also starts your error workflow. The workflow stays active and catches up on new messages once the connection is back. After a refused login it waits up to 30 minutes before the next attempt. Before n8n 2.7, n8n restarts the workflow itself after the third refused login, and other outages only appear in the log.

On first activation and after a UIDVALIDITY change, the watcher baselines existing messages. Deleted, Flags Changed and Mailbox Changed compare snapshots, so their cost scales with folder size and intermediate changes may be coalesced.

The active workflow stores cursors in n8n node static data. Manual tests start fresh. Persistence depends on n8n saving the workflow state after successful execution. For downstream processing use an idempotency key such as account, folder, UIDVALIDITY and UID. Include the event and flag state when processing changes.

## Examples

- Quick start: [Read your first email](examples/quick-start.json), also in [German](examples/quick-start.de.json).
- [Find unread invoices](examples/search.json) finds matching messages and only downloads their PDF files.
- [Mail assistant](examples/assistant.json) provides separate search, read, folder and attachment tools. The write tools for move, star and trash are routed through human review in chat. Choose model and IMAP credentials after import. Give only the Trash tool Full Access if needed. Review mail content before sending it to a model.
- [CalDAV Pro](examples/calendar.json) reviews incoming invitations and requests approval by email before writing.
- [Paperless-ngx](examples/paperless.json) selects PDFs and emits one item per file. Replace the example URL, select an HTTP Header Auth credential, and review the document destination before enabling upload.

The example workflows are inactive. Document upload is also disabled. The red credential markers in the imported assistant disappear after you choose credentials.

![Seven IMAP tools with a separate human review step for writes](docs/assistant.png)

## Calendar approval workflow

Install `n8n-nodes-imap-agent@1.5.0` and [CalDAV Pro **4.2.0**](https://www.npmjs.com/package/n8n-nodes-caldav-pro/v/4.2.0) in the same self-hosted n8n test instance and restart n8n.

1. Import [calendar.json](examples/calendar.json). Choose read-only IMAP credentials on the trigger and calendar reader. Use a test folder and a message arriving after activation.
2. Select the same writable target calendar and credentials on both CalDAV nodes. Enable **Dry Run** on **Apply Approved Change** to rehearse with no writes, then disable it when ready. Set the workflow time zone for all-day and floating dates.
3. Configure SMTP on **Request Approval**. Replace both `.invalid` addresses with fixed addresses you control. The reviewer must be able to reach the n8n webhook. Keep the approval mailbox private.
4. Start with a declined test invitation. Try approval next. Each invitation has a 24-hour review period. The template permits an approved cancellation to delete a managed copy, including a whole series. Turn off **Allow Delete** or **Entire Series** to narrow that scope.

**Prepare CalDAV Sync** groups exceptions and masters by UID. Each calendar part can have up to 250 VEVENTs and 2 MiB. The bridge handles REQUEST, PUBLISH and CANCEL with a mailto organizer. Verify the sender separately. An organizer field alone cannot establish identity.

The preview checks exact UIDs across visible calendars. Only managed personal copies with a matching organizer are updated or removed. The workflow sends no RSVP. CalDAV Pro uses SEQUENCE and DTSTAMP to compare revisions and EXDATE to exclude a cancelled instance. Successful active executions remember a deleted revision for 366 days. The **Skipped or conflicting** branch includes duplicate UIDs, stale messages and overlaps. Look at **Results** for decisions and errors. The review ID binds the decision to one preview. A changed revision or conflicting calendar state requires a fresh review.

Conflict checking covers 366 days from the later of today (UTC) or the first event for daily, weekly, monthly and yearly recurrence. Detached changes are checked at their new times. High-frequency rules, THISANDFUTURE and ambiguous matches require manual review. Matching uses the UID, so two different UIDs with identical titles remain distinct.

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

The build bundles all third-party libraries into `dist/nodes/Imap/vendor.js`. Import libraries only through `nodes/Imap/vendor.ts` and list them under `devDependencies`. The package check rejects runtime dependencies. `npm run check:audit` looks for known vulnerabilities in the bundled libraries, and a workflow repeats this every week.

Install the resulting tarball into the `nodes` directory in a disposable self-hosted n8n user folder and restart n8n. Use the same Node.js runtime as the target instance. The CI matrix builds against 1.x and 2.x versions of n8n-workflow.

For an isolated IMAPS test, use Java 21 and download [GreenMail standalone 2.1.3](https://repo.maven.apache.org/maven2/com/icegreen/greenmail-standalone/2.1.3/greenmail-standalone-2.1.3.jar) as `greenmail.jar` in this directory. Run `npm run test:imap` after build. The script checks the jar checksum, starts a loopback test server on ports 3993 and 8080 and stops it on exit. Use free ports and disposable fixtures.

For the local cross-node test, build CalDAV Pro 4.2.0 in a separate directory, install `Radicale==3.9.3` in an active Python environment and run `CALDAV_DIR=/path/to/caldav TEST_CALDAV=1 npm run test:imap`. It starts a disposable loopback calendar server.

### Translations

The forms are in English so far and can be translated. After a build, `node scripts/texts.mjs de` creates `nodes/Imap/languages/de.json` with all texts, and later adds new ones. Enter the translations and build the package again. n8n shows them if the environment variable `N8N_DEFAULT_LOCALE` names the same language. It applies to the whole instance. Empty entries stay English, but the tests require a complete file. If a text needs a different word in one place, put the place first, for example `"operation.flag: Flag"`. `node scripts/texts.mjs` lists all texts with their places. Error messages and the names of output fields stay English.

### Publishing

Run `npm run test:coverage` to enforce the 90% line coverage minimum. Configure npm trusted publishing for `Daisytwo/n8n-nodes-imap-ai` and `publish.yml`. For stable releases, bump the package version and merge to `main` with the exact commit title `Release n8n-nodes-imap-agent <version> [publish npm]`. After CI passes, the workflow creates the tag and GitHub release and publishes the tested archive with provenance under `latest`. Alternatively, publish a GitHub release with a matching `v<version>` tag. Prereleases use `next`.

MIT · [License](LICENSE) · Licenses of the bundled libraries: `THIRD_PARTY_LICENSES.txt` in the npm package
