# IMAP für n8n und KI-Agenten

[English](README.md) · [Beispielworkflows](examples) · [Änderungen](CHANGELOG.md)

Das Paket enthält **IMAP (AI)** mit 36 Operationen und den **IMAP AI Trigger** mit sechs Ereignissen. Du kannst damit Postfächer durchsuchen, ausgewählte Dateien verarbeiten und Termine aus Einladungen lesen.

**Installation** · Für Version **1.5.0** gib in n8n unter **Einstellungen → Community Nodes** den Paketnamen [n8n-nodes-imap-agent](https://www.npmjs.com/package/n8n-nodes-imap-agent) ein. Das GitHub-Repository heißt `n8n-nodes-imap-ai`. Wenn du bereits Version 0.4.0 verwendest, lies vor dem Update die [Hinweise zum Umstieg](#umstieg-von-npm-040).

n8n kündigt an, nicht verifizierte Community-Pakete künftig nur noch auf Wunsch zu installieren. Dieses Paket gehört dazu. Setze deshalb die Umgebungsvariable `N8N_UNVERIFIED_PACKAGES_ENABLED=true`, damit Installation und Updates weiter funktionieren.

## Einstieg

1. Installiere das Paket in einer selbst gehosteten n8n-Instanz. Für den Entwicklungsstand kannst du lokal ein npm-Paket bauen.
2. Erstelle eine IMAP-Node. Wähle zunächst **Read Only** und beschränke die erlaubten Ordner auf `INBOX`.
3. Importiere [Erste E-Mail lesen](examples/quick-start.de.json), wähle deine Zugangsdaten und starte den Workflow. Er zeigt die neueste Nachricht im Posteingang mit einer kurzen Vorschau. Dafür genügt ein Posteingang mit mindestens einer Mail.
4. Importiere danach [Ungelesene Rechnungen](examples/search.json). Die erste Node sucht ungelesene Nachrichten der letzten sieben Kalendertage mit „Rechnung“ im Betreff und einer PDF-Datei. Die zweite lädt aus den Treffern nur die PDF-Dateien. Passe die Filter an deinen Posteingang an.
5. Klappt etwas nicht, prüfe mit **Mailbox → Test Connection** die Verbindung. **List** zeigt die exakten Ordnerpfade an.

Beide Beispiele kommen mit **Read Only** aus und lassen deine Nachrichten ungelesen.

![Suche nach ungelesenen Rechnungen mit PDF in einem Testpostfach](docs/search.png)

## Node-Versionen

Die Node-Version ist unabhängig von der Paketversion. Gespeicherte Nodes behalten ihre Version und damit ihre Felder und ihre Ausgabe. Neue Nodes verwenden Version 4, neue Trigger Version 3. Um eine neue Version in einem bestehenden Workflow zu nutzen, füge die Node neu ein.

### Version 4

**Version 4 ändert eine E-Mail nur, wenn Ordner, UID und UIDVALIDITY zusammen bekannt sind.** Dieselbe UID gibt es in jedem Ordner, und manche Server vergeben auch dieselbe UIDVALIDITY an mehrere Ordner. Ältere Versionen können deshalb eine falsche E-Mail verschieben oder löschen, wenn der eingestellte Ordner nicht zur UID passt.

| | Version 1 bis 3 | Version 4 |
| --- | --- | --- |
| Auswahl der E-Mail | Drei einzelne Felder. **Mailbox** steht auf INBOX, **Expected UIDVALIDITY** ist freiwillig. | **Use Email from Previous Step** übernimmt alle drei Angaben aus derselben Eingabe. **Enter Manually** ist die Alternative. |
| Fehlende oder widersprüchliche Angaben | Die Node arbeitet mit den Vorgaben weiter | Die Node bricht ab, bevor sie etwas ändert |
| Bulk Move und Bulk Mark Read | UIDs aus einem Ordner, durch Kommas getrennt | Alle E-Mails der Eingabe, auch aus mehreren Ordnern |
| Ausgabe nach einer Änderung | Nennt den alten Ort der E-Mail | Nennt den neuen Ort, damit der nächste Schritt dieselbe E-Mail findet |
| Umfang der Ausgabe | **Output Format**, **Include Body** und **Include Attachments** unter Options | Ein Feld **Output** |

### Version 3

| | Version 1 und 2 | Ab Version 3 |
| --- | --- | --- |
| `headers` | Je nach Ausgabe Text, JSON als Text oder Objekt | Immer Text wie in der Mail. Mehrfach vorhandene Kopfzeilen wie Received stehen untereinander. |
| Bilder in `textHtml` | Als Daten eingebettet, was die Ausgabe stark vergrößert | Als Verweis wie `cid:logo` |
| Eingebettete Bilder, etwa ein Logo in der Signatur | Zählen als Anhang | Zählen nicht als Anhang, bei New Email with Attachments, den Anhangfiltern der Suche und `hasAttachments` |
| Get Thread | Sucht im gewählten Ordner | Sucht auch im Gesendet-Ordner |

Mit den Optionen **Embed Images in HTML**, **Ignore Embedded Images** und **Include Sent Folder** änderst du die letzten drei Punkte für jede Node einzeln.

## Umstieg von npm 0.4.0

Sichere deine Workflows und Zugangsdaten vor dem Update und teste es in einer separaten Instanz. Gespeicherte Nodes mit den Typen `n8n-nodes-imap-agent.imap`, `.imapTool` und `.imapTrigger` behalten ihre Kennungen, die Node-Version 1 und die Zugangsdaten vom Typ `imapApi`.

- Beim Verschieben, Kopieren, Löschen und Markieren bleibt in Version 1 das Feld `uids` erhalten. Listen und aufsteigende Bereiche wie `1,3:5` und `10:*` werden vor dem Schreiben auf vorhandene Nachrichten begrenzt. Es gilt das Limit des Kontos. Die Ausgabe enthält `uids` als Text und `requestedCount` als Zahl oder bei Sternchen als `null`.
- Trigger der Version 1 behalten Ordner, Ereignisauswahl, Filter, manuelle Stichprobe und Downloadoptionen. Bei gleicher UIDVALIDITY setzt der Trigger ab dem gespeicherten Wert `lastUidNext` fort. Prüfe vor der Aktivierung, ob Konto und Ordner noch stimmen. Änderungen an Markierungen und Löschungen werden anhand der UID erkannt. Kurzlebige Serverfelder wie `seq` können entfallen.
- Bei Anhängen prüft Version 1 die dekodierte Dateigröße und liest die gesamte Nachricht bis zum Limit des Kontos. Ab Version 2 überträgt die Node ausgewählte Teile als Stream. Teste große Dateien vor dem Umstieg.
- Falls du einen früheren GitHub-Teststand unter dem Repository-Namen installiert hast, importiere die neuen Beispiele oder füge die betroffenen Nodes neu ein. Prüfe die Zugangsdaten und Ausdrücke vor der Aktivierung.

### Berechtigungen und Verhalten

- Zugangsdaten ohne Berechtigungsprofil erhalten **Read Only**. Wähle für bestehende Schreibvorgänge bewusst Assistant oder Full Access aus.
- Die bisherige Operation `delete` heißt **Delete Permanently** und erfordert eine Bestätigung. Für die normale Ablage im Papierkorb nutze **Move to Trash**.
- Die Option **Validate Server Certificate** verwendet weiterhin den gespeicherten Wert `rejectUnauthorized`. TLS 1.2 ist die Mindestversion. Bei deaktiviertem implizitem TLS verlangt die Node STARTTLS.
- Der Verbindungsaufbau und die Inaktivität des Sockets haben getrennte Zeitlimits. Standardmäßig gelten 25 MiB pro Eingabe und maximal 250 Ergebnisse.
- Ungültige Datumsangaben und widersprüchliche Filter erzeugen Fehler. Die Anhangerkennung wertet die MIME-Struktur aus. Kleine Dateien werden unabhängig von der Nachrichtengröße berücksichtigt.
- Verwende den Ordner, die `uid` und die Zeichenkette `uidValidity` gemeinsam. Nach dem Verschieben kann die UID im Ziel anders sein. [Version 4](#version-4) nimmt dir beides ab.

## Zugangsdaten

**IMAP API** verwendet Host, Benutzername und Passwort oder ein manuell ausgestelltes XOAUTH2-Token. Üblich sind Port 993 mit implizitem TLS oder Port 143 mit STARTTLS. Manuell hinterlegte Tokens musst du nach Ablauf ersetzen.

Für **Google OAuth2** und **Microsoft OAuth2** registrierst du die in n8n angezeigte Weiterleitungsadresse beim Anbieter. Trage Client-ID, Client-Secret und die E-Mail-Adresse ein und verbinde das Konto. Die Anwendung benötigt IMAP-Zugriff und Offlinezugriff. Wenn die IMAP-Anmeldung abgelehnt wird, fordert die Node über n8n einmal ein neues Token an und versucht die Anmeldung erneut. Das ist ab n8n 1.119 möglich. Prüfe die IMAP-Verbindung zusätzlich mit **Test Connection**.

Gilt deine Anwendung bei Microsoft nur für eine Organisation, trage unter **Tenant** deren Verzeichnis-ID oder Domain ein. Sonst bleibt dort `common`.

| Profil | Rechte |
| --- | --- |
| Read Only | Lesen, Suchen, Herunterladen, Kalenderdaten auslesen, Ordnerinformationen und Trigger |
| Assistant | Zusätzlich verschieben, kopieren, archivieren, wiederherstellen, markieren und Entwürfe speichern |
| Full Access | Zusätzlich Papierkorb, Rohdaten anhängen, Ordner verwalten und endgültig löschen |

Bei **Allowed Folders** kommt ein vollständiger Pfad in jede Zeile. Leer bedeutet alle Ordner. Nur beim Posteingang spielt die Groß- und Kleinschreibung keine Rolle. Die Liste gilt auch für Ziele, Mehrordnersuche und Trigger. Bei beschränkter Ordnerauswahl sind Umbenennen und Löschen von Ordnern gesperrt, da diese Vorgänge Unterordner betreffen können. Für unterschiedliche Aufgaben kannst du getrennte Zugangsdaten mit eigenen Rechten anlegen.

## Funktionen mit Screenshots

| Bereich | Operationen |
| --- | --- |
| [Lesen](docs/read.png) | Suchen, Zählen, einzelne oder neueste Nachricht abrufen, Konversation finden |
| [Ablage](docs/move.png) | Verschieben, mehrere Nachrichten verschieben, kopieren, archivieren, Papierkorb, wiederherstellen und endgültig löschen |
| [Markierungen und Entwürfe](docs/write.png) | Flag setzen und entfernen, gelesen oder ungelesen markieren, mehrere Nachrichten als gelesen markieren, Entwurf oder Antwort-Entwurf speichern und RFC822 hinzufügen |
| [Ordner](docs/folders.png) | Auflisten, Status, Speicherkontingent, Verbindungstest, erstellen, umbenennen und löschen |
| [Downloads](docs/files.png) | Anhänge auflisten oder herunterladen und EML exportieren |
| [Einladungen](docs/invites.png) | Einladung mit ICS-Text extrahieren, ICS-Datei abrufen, Termindaten lesen, Änderung und Absage erkennen, CalDAV-Abgleich vorbereiten |

### Suche und Ausgabe

Die Felder werden mit UND verknüpft. Für **OR Criteria** verwende zum Beispiel `[{"from":"buchhaltung@example.org"},{"subject":"Rechnung"}]`. Mit **NOT Criteria** kannst du etwa `{"subject":"Mahnung"}` ausschließen. Diese Untergruppen unterstützen serverseitige Suchkriterien. Dateiname und MIME-Typ gelten auf oberster Ebene gemeinsam für denselben Anhang. Wildcards wie `image/*` sind möglich. Ob dabei auch Bilder im HTML-Text zählen, etwa ein Logo in der Signatur, legt **Ignore Embedded Images** fest. Die Option gilt auch für `hasAttachments` in der Vorschau.

**Since** schließt den Starttag ein, **Before** den Endtag aus. Verwende `YYYY-MM-DD`. **Last Days** zählt den heutigen UTC-Kalendertag mit. Bei **Additional Folders** steht je ein zusätzlicher Pfad pro Zeile. In einem Ordner sortiert die Node nach UID, über mehrere Ordner nach internem Datum. **Offset** beginnt bei null und wird nach dem Anhangfilter angewendet. Zwischen Seiten können sich Treffer ändern. **Count** liefert die Gesamtzahl. Wird eine Nachricht nach der Suche verschoben oder gelöscht, fehlt sie in der Ausgabe.

**Get Thread** sucht bis zu 20 Kennungen aus Message-ID, In-Reply-To und References in den Mailheadern. Fehlende Verweise oder Teiltreffer können zu unvollständigen oder zusätzlichen Ergebnissen führen. **Include Sent Folder** findet auch deine eigenen Antworten, wenn der Server den Gesendet-Ordner kennzeichnet und die Zugangsdaten ihn erlauben.

Das Feld **Output** legt fest, was du je E-Mail bekommst. Bis Version 3 heißt es **Output Format** und steht unter Options:

| Output | Bis Version 3 | Ergebnis |
| --- | --- | --- |
| [Short Preview](docs/compact.png) | Short Preview (AI Compact) | Absender, Betreff, Dateiliste und die ersten 500 Zeichen des Textes. Bevorzugt Klartext und wandelt ersatzweise HTML um. Die Vorschau entsteht in deinem n8n, ein KI-Dienst ist nicht beteiligt. Lange Texte werden nur so weit geladen wie nötig. |
| Details Only | Metadata Only | Absender, Empfänger, Betreff, Datum, Markierungen und Dateiliste. In `attachments` steht je Datei die Nummer `part`. Bilder im HTML-Text tragen `embedded: true`. |
| Details and Text | Standard mit **Include Body**, bei Get ohne | Zusätzlich Text und HTML. Ohne Include Body liefert Standard bei der Suche und bei Get Latest keinen Text. |
| Everything with Files | Full | Zusätzlich alle Kopfzeilen und die Anhänge als Binärdaten |
| Original Message (EML) | Raw EML | Die unveränderte Nachricht im Binärfeld `data` |

Die Suchfilter für Dateien wählen nur die E-Mails aus. Von einem Treffer bekommst du trotzdem alle Dateien. Brauchst du nur die PDF-Dateien, nutze **Download Attachments** mit **Attachment Filter**. Options zeigt nur, was sich auf die gewählte Ausgabe auswirkt.

**Links in HTML Text** legt fest, wie aus HTML Text wird, wenn der Absender keinen Klartext mitschickt. Ohne Änderung bleiben alle Adressen erhalten. **Keep Links Only** lässt Bildadressen weg, **Remove All Links** auch die Linkziele. Beide behalten den Wortlaut, trennen Tabellenzellen durch ein Leerzeichen und wandeln Überschriften nicht in Großbuchstaben um. Ein Klartextteil des Absenders bleibt immer unverändert, außer er ist leer. Dann wird das HTML umgewandelt.

Ist das HTML extrem groß oder verschachtelt, liefert die Node den Text ohne Gestaltung. So kann eine bösartige Nachricht n8n nicht zum Absturz bringen.

Textbereinigung entfernt bei Bedarf Zitate und übliche Signaturtrenner. **Remove Quotes** lässt Zeilen mit `>` weg und alles unterhalb der Einleitung einer früheren Nachricht, wie Gmail, Thunderbird und Outlook sie auf Deutsch und Englisch schreiben. Beginnt eine Nachricht mit den Kopfzeilen von Outlook, gilt sie als weitergeleitet und bleibt erhalten. Die Erkennung ist heuristisch. Die bereinigte Ausgabe lässt das ursprüngliche HTML weg, sofern die Nachricht Text enthält. **Download Attachments** lädt die ausgewählten MIME-Teile als Datenstrom in `attachment_0`, `attachment_1` und weitere Felder. Mit **Part Number** wählst du sie nach der Nummer `part` aus, mehrere durch Kommas getrennt. Bei Überschreitung der Obergrenze schlägt das Eingabe-Item fehl.

**Als Datei zählt, was auch ein Mailprogramm als Anhang zeigt.** Dazu gehören Kalendereinladungen und Dateien ohne Namen, etwa eine PDF-Datei, die der Absender nicht benannt hat. Dateien ohne Namen stehen in der Liste hinter allen anderen, und ein Filter nach dem Namen findet sie nicht. Bilder im HTML-Text und digitale Signaturen stehen nur in der Liste, wenn sie einen Namen haben. Sonst lädst du sie über ihre Nummer, die Get mit **Everything with Files** nennt.

### Absenderprüfung und Abmeldelink

Beides findest du unter **Options** der Leseoperationen und des Triggers ab Node-Version 2. Dafür genügen die Kopfzeilen. Der Trigger liefert die Felder deshalb auch bei Nachrichten über dem Größenlimit.

**Include Sender Check** ergänzt `senderCheck` mit den Ergebnissen, die dein Mailserver beim Empfang notiert hat:

```json
{ "server": "mx.example.org", "spf": "pass", "dkim": "pass", "dmarc": "pass" }
```

- `dmarc` sagt, ob die sichtbare Absenderdomain echt ist. SPF oder DKIM allein können auch für eine andere Domain bestehen.
- Fehlt ein Ergebnis, steht dort `null`. Das heißt unbekannt, nicht bestanden. Ein `pass` bestätigt die Domain, nicht die guten Absichten des Absenders.
- Absender können gefälschte Ergebnisse mitschicken. Die Node verwendet nur die obersten und weitere desselben Servers bis zur nächsten Received-Zeile. Trägt dein eigener Server nichts ein, kann trotzdem ein gefälschtes Ergebnis oben stehen. Vergleiche `server` mit dem Server deines Anbieters oder trage ihn unter **Sender Check Server** ein, dann zählen nur seine Ergebnisse.

**Include Unsubscribe Link** ergänzt `unsubscribe` mit `url`, `mailto` und `oneClick`. Ohne List-Unsubscribe-Kopfzeile steht dort `null`. `oneClick` bedeutet, dass der Absender unter `url` eine POST-Anfrage mit `List-Unsubscribe=One-Click` annimmt. Die Node ruft die Adresse nie auf. Eine Abmeldung verrät dem Absender, dass deine Adresse benutzt wird. Melde dich deshalb nur bei Absendern ab, die du kennst.

### Änderungen im Postfach

**Use Email from Previous Step** ist die Vorgabe aller Operationen, die mit bestimmten E-Mails arbeiten, auch beim Lesen, Herunterladen und bei Einladungen. Verbinde die Node mit der Suche, dem Trigger oder einer anderen IMAP-Node. **Email from Input** zeigt schon vor dem Ausführen, welche E-Mail gemeint ist.

![Auswahl der E-Mail aus dem vorherigen Schritt, von Hand und mit fehlenden Angaben](docs/email.png)

- **Alle Angaben kommen aus derselben Eingabe.** Fehlt `mailbox`, `uid` oder `uidValidity`, bricht die Node ab. Bei mehreren Eingaben prüft sie zuerst alle und ändert bis dahin nichts.
- **Kennt die Eingabe die Message-ID, wird sie verglichen.** So fällt auch ein falsch gewähltes Konto auf, das denselben Ordner mit denselben Nummern enthält. Fehlt die Message-ID oder ist sie in beiden Konten gleich, kann die Node die Konten nicht unterscheiden. Der Trigger liefert sie bei neuen E-Mails, Version 4 bei jeder E-Mail außer nach Save Draft, Save Reply Draft und Append.
- **Lässt eine Node dazwischen die Felder weg,** wähle **Enter Manually** und übernimm sie mit Ausdrücken, etwa `{{ $('Search').item.json.mailbox }}`. Zum Schreiben sind Ordner, UID und UIDVALIDITY Pflicht. Zum Lesen genügen Ordner und UID, dann fällt eine Verwechslung aber nicht auf. Übernimm auch die **Message ID**. Ohne sie erkennt die Node einen falschen Ordner oder ein falsches Konto mit denselben Nummern nur, wenn die Eingabe dieselbe E-Mail nennt.
- **Bulk Move** und **Bulk Mark Read** bearbeiten alle Eingaben zusammen, mit einer Anfrage je Ordner und Ziel. Vor der ersten Änderung prüfen sie alle E-Mails und Zielordner. Steht eine E-Mail mehrfach in der Eingabe, wird sie nur einmal bearbeitet. Bei zwei verschiedenen Zielen für dieselbe E-Mail bricht die Node ab. Es gilt das Limit **Maximum Results per Input** der Zugangsdaten.
- **Die Ausgabe nennt die E-Mail dort, wo sie jetzt liegt,** und unter `source` den alten Ort. Nach **Copy** bleibt es das Original, die Kopie steht unter `copy`. Teilt der Server die neue UID nicht mit, fehlt sie, und ein folgender Schritt bricht ab.
- **Als Werkzeug eines KI-Agenten** gibt es keinen vorherigen Schritt. Das Modell muss zum Schreiben alle drei Angaben nennen. Lass es auch die Message-ID übernehmen, wie im Beispiel [KI-Assistent](examples/assistant.json).

**Bei mehreren Eingaben kann ein Fehler auftreten, wenn frühere E-Mails schon geändert sind.** IMAP kann Änderungen nicht zurücknehmen. Wann ein Fehler auffällt, hängt von der Operation ab:

| Fehler | Move, Delete und andere einzelne Aktionen | Bulk Move und Bulk Mark Read |
| --- | --- | --- |
| Ordner, UID oder UIDVALIDITY fehlt in einer Eingabe | vor der ersten Änderung | vor der ersten Änderung |
| E-Mail nicht mehr da, falsche Message-ID, Zielordner fehlt | erst bei der betroffenen Eingabe | vor der ersten Änderung |
| Verbindungsabbruch, fehlende Rechte, volles Postfach, Änderungen durch andere Programme | während der Änderung | während der Änderung |

Bricht die Node ab, steht in der Fehlermeldung, wie viele E-Mails schon geändert sind. Mit **Continue on Fail** bekommen nur die betroffenen Eingaben einen Fehler. Die übrigen laufen weiter.

In den Versionen 1 bis 3 gibst du Ordner und UID einzeln an, bei Sammelaktionen die UIDs eines Ordners durch Kommas getrennt. **Expected UIDVALIDITY** schützt dort vor veralteten Zuordnungen, aber nicht vor einem falschen Ordner mit denselben Nummern.

**Automatic** verwendet für Archiv, Entwürfe und Papierkorb den Ordner, den der Server dafür kennzeichnet. Alternativ wählst du den Zielordner aus. Bei Gmail verschiebt **Archive** nach „Alle Nachrichten“. **Restore** verwendet standardmäßig INBOX.

**Create Missing Folder** bei Move, Bulk Move und Copy legt den Zielordner an, wenn er fehlt. Einen neuen Namen gibst du unter **Target Folder** als Ausdruck an. Zum Anlegen ist Full Access nötig, und **Allowed Folders** gilt weiterhin. Mit dem Profil Assistant funktioniert die Option nur für vorhandene Ordner. In der Ausgabe steht `folderCreated`. Gleichzeitige Läufe können denselben neuen Ordner verwenden.

**Save Draft** und **Save Reply Draft** versenden keine E-Mail. Die Entwürfe gelten als gelesen.

Bei einer abgelehnten Anmeldung versucht es die Node auch mit **Continue on Fail** nur einmal und meldet den Fehler für alle übrigen Items. So sperrt der Anbieter nicht das Konto.

Endgültiges Löschen von Nachrichten erfordert UIDPLUS. Beim Verschieben ohne MOVE prüft die Node die Kopierbestätigung vor dem Entfernen der Quelle. Bei einer Kopie ohne UID-Zuordnung meldet sie `unconfirmed`. Prüfe bei einem Fehler beide Ordner vor einem erneuten Versuch. Eine erfolgreiche Entfernung bezieht sich auf den ausgewählten Ordner.

### Antwort-Entwürfe

**Save Reply Draft** beantwortet die gewählte Nachricht und speichert das Ergebnis im Entwurfsordner oder in einem Ordner deiner Wahl. Dein Mailprogramm zeigt den Entwurf im selben Verlauf.

- Der Entwurf geht an Reply-To oder den Absender. Beantwortest du eine eigene Nachricht, geht er an deren Empfänger.
- **Reply to All** setzt die übrigen Empfänger in Cc. Deine eigene Adresse fehlt dabei, wenn sie der Benutzer der Zugangsdaten ist oder unter **From** steht. Trage bei einem Alias **From** ein.
- **Quote Original Message** hängt den ursprünglichen Text unter deinen und ist zunächst an. HTML-Nachrichten werden als Text zitiert, ohne Bilder und Formatierung.
- Unter **Options** ergänzt du From, Cc, Bcc, Anhänge aus Binärfeldern und einen HTML-Text. Das gilt auch für **Save Draft**.
- Die Ausgabe enthält genau die Empfänger des Entwurfs in `to`, `cc` und `bcc`. Doppelte Adressen lässt die Node weg, und aus einer Gruppe werden einzelne Adressen.

Die ursprüngliche Nachricht bleibt unverändert und gilt nicht als beantwortet, denn es wurde noch nichts versendet. Ihre Anhänge werden nicht übernommen.

## Trigger

**Trigger der Node-Version 1** · Überschreitet eine Nachricht beim Laden von Text, Kopfzeilen oder Anhängen das Größenlimit, gibt der Trigger die Metadaten mit `contentSkipped: true`, `skipReason: "sizeLimitExceeded"` und `maxBytes` aus. Prüfe `{{ $json.contentSkipped === true }}` in einer IF-Node vor der Inhaltsverarbeitung. Der Trigger verarbeitet die nächste Nachricht weiter. Bei Verbindungsfehlern versucht er es erneut.

**Kalendereinladungen** · Die Node liest den im MIME-Teil angegebenen Zeichensatz und verwendet ohne Angabe UTF-8, auch wenn der Server dafür US-ASCII meldet. Bei unbekannter oder ungültiger Kodierung stoppt das Einlesen dieser Einladung. Mit **Extract ICS** erhältst du die unveränderten Dateidaten. `start` und `end` enthalten die Ortszeit mit der Zeitzone in `timezone`. `startUtc` und `endUtc` nennen denselben Zeitpunkt in UTC, auch bei Zonennamen von Outlook wie „W. Europe Standard Time“. Bei ganztägigen Terminen und Zeiten ohne Zone fehlen sie.

Der [IMAP AI Trigger](docs/trigger.png) unterstützt neue E-Mails, neue ungelesene E-Mails, neue E-Mails mit Anhängen, entfernte Nachrichten, geänderte Markierungen und allgemeine Ordneränderungen. Je überwachtem Ordner entsteht eine Verbindung. IDLE wird durch regelmäßige Prüfungen ergänzt. Alternativ kannst du reines Polling wählen. Verbindungsabbrüche führen zu erneuten Verbindungsversuchen mit wachsendem Abstand.

Dauert ein Ausfall länger als fünf Minuten oder lehnt der Server die Anmeldung dreimal ab, speichert der Trigger einmal eine fehlgeschlagene Ausführung. Damit startet auch dein Error Workflow. Der Workflow bleibt aktiv und holt neue Nachrichten nach, sobald die Verbindung wieder steht. Nach einer abgelehnten Anmeldung wartet er bis zu 30 Minuten vor dem nächsten Versuch. Vor n8n 2.7 übernimmt n8n nach der dritten abgelehnten Anmeldung selbst den Neustart, andere Ausfälle stehen dort nur im Log.

Der Trigger gibt Ordner, UID und UIDVALIDITY aus. Eine verbundene IMAP-Node arbeitet damit direkt weiter. Den Inhalt holst du mit Get oder Download, oder du ergänzt ihn unter **Options**:

| Option (ab Node-Version 2) | Wirkung |
| --- | --- |
| Include Body | Ergänzt Text, HTML, Empfänger und Datum jeder neuen Nachricht. Sie gilt dadurch nicht als gelesen. |
| Include Headers | Ergänzt alle Kopfzeilen. Ohne Include Body lädt der Trigger dafür nicht die ganze Nachricht. |
| Include Sender Check, Include Unsubscribe Link | Siehe [Absenderprüfung und Abmeldelink](#absenderprüfung-und-abmeldelink) |
| Links in HTML Text | Siehe [Ausgabeformate](#suche-und-ausgabe) |
| Embed Images in HTML, Ignore Embedded Images | Siehe [Version 3](#version-3). Die zweite Option gilt für New Email with Attachments. |
| One Execution per Item | Startet für jede Nachricht oder Änderung einen eigenen Lauf. Sonst teilen sich gleichzeitig eintreffende Nachrichten einen Lauf. |

Mit **Filters** startet der Workflow nur bei passenden neuen Nachrichten. **From Contains**, **Recipient Contains** (An und Cc) und **Subject Contains** nehmen einen Wert pro Zeile, einer davon genügt. Füllst du mehrere Felder aus, müssen alle zutreffen. Groß- und Kleinschreibung spielt keine Rolle. Übersprungene Nachrichten werden nicht heruntergeladen und auch nach einer Änderung des Filters nicht nachgemeldet. Änderst du ihn, während der Workflow inaktiv ist, meldet der Trigger zwischenzeitlich eingetroffene Nachrichten nur, wenn sie zum alten und zum neuen Filter passen. Die Filter gelten für New Email, New Unread Email und New Email with Attachments.

Getrennte Läufe können parallel arbeiten. Schritte wie das Anlegen eines Ordners müssen deshalb auch doppelt funktionieren. Begrenze die Zahl gleichzeitiger Läufe in n8n, wenn sich viele Nachrichten anstauen können.

Eine Nachricht über dem Größenlimit der Zugangsdaten kommt mit Metadaten, `contentSkipped: true` und `skipReason: "sizeLimitExceeded"` an. Die Kopfzeilen sind trotzdem dabei, wenn du sie ausgewählt hast. Lässt sich eine Nachricht fünfmal hintereinander nicht laden oder auswerten, kommt sie nach etwa einer Minute mit `skipReason: "unreadable"` an und hält spätere Nachrichten nicht auf. Vor dem letzten Ladeversuch prüft der Trigger an einer anderen Nachricht des Ordners, ob der Server überhaupt etwas liefert. Bei einem allgemeinen Ausfall überspringt er deshalb nichts. Gibt es im Ordner keine andere lesbare Nachricht, versucht der Trigger weiterhin, sie zu laden. Sobald sie wieder lesbar ist, verarbeitet er sie auch ohne weitere Eingänge. Bleibt sie unlesbar, benötigt er eine weitere lesbare Nachricht, bevor er sie überspringt. Ist ein Filter gesetzt und fehlen auch Absender und Betreff, steht sie nur im Log. **New Unread Email** fragt dann den Gelesen-Status einzeln ab und lässt gelesene Nachrichten aus. Bleibt der Status etwa eine weitere Minute unbekannt, steht die Nachricht ebenfalls nur im Log. `skipReason: "removed"` bedeutet, dass die Nachricht schon verschoben oder gelöscht war. Prüfe `{{ $json.contentSkipped === true }}` vor der Inhaltsverarbeitung.

Bei der ersten Aktivierung und nach einem Wechsel von UIDVALIDITY wird der vorhandene Bestand als Ausgangspunkt übernommen. Löschungen und Markierungsänderungen erkennt die Node durch Vergleiche des Ordnerbestands. Das benötigt bei großen Ordnern entsprechend mehr Ressourcen. Änderungen zwischen zwei Prüfungen können zusammenfallen.

Aktive Workflows verwenden den statischen Node-Speicher von n8n. Manuelle Tests beginnen ohne gespeicherten Stand. Die dauerhafte Speicherung hängt vom erfolgreichen Workflow-Lauf ab. Verwende für Folgeschritte einen eindeutigen Schlüssel aus Konto, Ordner, UIDVALIDITY und UID. Berücksichtige bei Änderungen auch das Ereignis und den aktuellen Zustand.

## Vorlagen

- Schnellstart: [Erste E-Mail lesen](examples/quick-start.de.json), auch auf [Englisch](examples/quick-start.json).
- [Ungelesene Rechnungen](examples/search.json) sucht passende Nachrichten und lädt nur ihre PDF-Dateien.
- [KI-Assistent](examples/assistant.json) bietet sieben Werkzeuge. Verschieben, Markieren und Papierkorb brauchen eine Freigabe im Chat. Wähle das Sprachmodell und für jedes Werkzeug passende Zugangsdaten. Prüfe vorab, welche E-Mail-Daten an das Modell gehen dürfen.
- [CalDAV Pro](examples/calendar.json) prüft Kalendereinladungen und fragt vor Änderungen per E-Mail nach deiner Freigabe.
- [Paperless-ngx](examples/paperless.json) trennt PDFs in einzelne Items auf. Ersetze die Beispieladresse und richte HTTP Header Auth ein.

Alle Vorlagen sind inaktiv. Der Dokumentenupload ist zusätzlich deaktiviert. Rote Hinweise im Beispielbild markieren noch fehlende Zugangsdaten.

![Werkzeuge mit Freigabe im Chat](docs/assistant.png)

## Kalenderfreigabe einrichten

Die [Vorlage](examples/calendar.json) verbindet **n8n-nodes-imap-agent 1.5.0** mit [CalDAV Pro **4.2.0**](https://www.npmjs.com/package/n8n-nodes-caldav-pro/v/4.2.0). Die Vorlage enthält keine Zugangsdaten.

1. Installiere `n8n-nodes-imap-agent@1.5.0` und `n8n-nodes-caldav-pro@4.2.0` in derselben selbst gehosteten n8n-Testinstanz und starte n8n neu.
2. Importiere die Vorlage und wähle für den Trigger und **Prepare Calendar Sync** ein IMAP-Konto mit Leserechten. Beginne mit einem Testordner. Der Trigger beachtet nur Nachrichten, die nach der Aktivierung eintreffen.
3. Verwende in **Preview Invitation** und **Apply Approved Change** dieselben CalDAV-Zugangsdaten und denselben beschreibbaren Zielkalender. Kontrolliere die Zeitzone des Workflows. Für einen Test ohne Schreibzugriff aktiviere **Dry Run** in **Apply Approved Change** und deaktiviere die Option erst nach der Prüfung.
4. Hinterlege in **Request Approval** deine SMTP-Zugangsdaten und ersetze beide Adressen mit der Endung `.invalid` durch feste eigene Adressen. Nur die vorgesehene Person sollte das Freigabepostfach lesen. Für die Antwort muss sie die n8n-Webhook-Adresse erreichen können.
5. Prüfe mit einer Testeinladung zuerst **Ablehnen**, dann **Freigeben**. Die Vorlage wartet bis zu 24 Stunden je Entscheidung. Eine genehmigte Absage darf auch den gesamten verwalteten Termin löschen. Deaktiviere dafür bei Bedarf **Allow Delete** und **Entire Series**.

### Was geprüft wird

**Prepare CalDAV Sync** gruppiert zusammengehörige Termine und Ausnahmen nach UID. Pro Kalenderteil gelten höchstens 2 MiB und 250 VEVENT-Einträge. Die Vorlage verarbeitet REQUEST, PUBLISH und CANCEL mit Organisatoradresse. Eine solche Adresse in einer Einladung ist kein Nachweis der Absenderidentität. Prüfe den Absender vor der Freigabe.

CalDAV Pro vergleicht alle für das Konto sichtbaren Kalender. Es erstellt lokale Kopien ohne Teilnehmerbenachrichtigung und aktualisiert oder entfernt nur selbst verwaltete Einträge mit passender UID und Organisatoradresse. Die Version ergibt sich aus SEQUENCE und bei Gleichstand aus DTSTAMP. Eine abgesagte Wiederholung erhält einen EXDATE-Eintrag. Nach einer genehmigten Löschung merkt sich der aktive Workflow die Version bei erfolgreicher Ausführung für 366 Tage.

Der Zweig **Skipped or conflicting** sammelt unter anderem Duplikate, veraltete Versionen und Überschneidungen. **Results** zeigt die Entscheidungen und Fehler der Ausführung. Die Freigabe gilt für die konkrete Vorschau. Ändert sich der Stand vor dem Schreiben, ist eine neue Prüfung nötig. Ein Konflikt wird in der Vorlage nie automatisch übergangen.

Für tägliche, wöchentliche, monatliche und jährliche Serien umfasst die Konfliktprüfung 366 Tage ab dem ersten Termin oder dem heutigen UTC-Tag, falls die Serie schon begonnen hat. Einzelne verschobene Termine werden an ihrem neuen Zeitpunkt geprüft. Hochfrequente Regeln, Änderungen ab einem Stichtag mit THISANDFUTURE und mehrdeutige Zuordnungen erfordern eine manuelle Prüfung. Duplikate werden anhand der UID erkannt. Unterschiedliche UIDs mit gleichem Titel gelten als unterschiedliche Termine.

## Entwicklung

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

Der Build fasst alle Bibliotheken in `dist/nodes/Imap/vendor.js` zusammen. Importiere Bibliotheken nur über `nodes/Imap/vendor.ts` und trage sie unter `devDependencies` ein. Die Paketprüfung lehnt Laufzeit-Abhängigkeiten ab. `npm run check:audit` sucht nach bekannten Sicherheitslücken in den eingebauten Bibliotheken, was ein Workflow auch jede Woche erledigt.

Installiere das erzeugte npm-Archiv im `nodes`-Verzeichnis einer n8n-Testinstanz und starte sie neu. Für den IMAPS-Test benötigst du Java 21 und [GreenMail 2.1.3](https://repo.maven.apache.org/maven2/com/icegreen/greenmail-standalone/2.1.3/greenmail-standalone-2.1.3.jar) als `greenmail.jar`. Starte nach dem Build `npm run test:imap`. Das Skript prüft die Datei und startet einen temporären lokalen Server auf den Ports 3993 und 8080.

Für den gemeinsamen Test erstelle den Build von CalDAV Pro 4.2.0 in einem zweiten Verzeichnis, installiere `Radicale==3.9.3` in einer aktiven Python-Umgebung und starte `CALDAV_DIR=/pfad/zu/caldav TEST_CALDAV=1 npm run test:imap`. Die Tests erstellen einen lokalen Testkalender.

### Übersetzungen

Die Formulare sind bisher englisch und lassen sich übersetzen. `node scripts/texts.mjs de` legt nach dem Build `nodes/Imap/languages/de.json` mit allen Texten an und ergänzt später neue. Trage die Übersetzungen ein und baue das Paket neu. n8n zeigt sie an, wenn die Umgebungsvariable `N8N_DEFAULT_LOCALE` dieselbe Sprache nennt. Sie gilt für die ganze Instanz. Leere Einträge bleiben englisch, die Tests verlangen aber eine vollständige Datei. Braucht ein Text an einer Stelle ein anderes Wort, stelle ihm den Ort voran, zum Beispiel `"operation.flag: Flag"`. `node scripts/texts.mjs` listet alle Texte mit ihren Orten auf. Fehlermeldungen und die Namen der Ausgabefelder bleiben englisch.

### Veröffentlichung

Mit `npm run test:coverage` prüfst du die Mindestabdeckung von 90 % der Quellcodezeilen. Richte in npm Trusted Publishing für `Daisytwo/n8n-nodes-imap-ai` und `publish.yml` ein. Für stabile Releases aktualisiere die Paketversion und verwende beim Merge in `main` genau den Commit-Titel `Release n8n-nodes-imap-agent <Version> [publish npm]`. Nach erfolgreichen Tests erstellt der Workflow Tag und GitHub-Release und veröffentlicht das getestete Paket mit Herkunftsnachweis unter `latest`. Alternativ startet ein veröffentlichtes GitHub-Release mit passendem Tag `v<Version>` den Workflow. Vorabversionen erhalten `next`.

[MIT-Lizenz](LICENSE) · Lizenzen der eingebauten Bibliotheken: `THIRD_PARTY_LICENSES.txt` im npm-Paket
