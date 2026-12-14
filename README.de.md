# IMAP für n8n und KI-Agenten

[English](README.md) · [Beispielworkflows](examples) · [Änderungen](CHANGELOG.md)

Das Paket enthält **IMAP (AI)** mit 34 Operationen und den **IMAP AI Trigger** mit sechs Ereignissen. Du kannst damit Postfächer durchsuchen, ausgewählte Dateien verarbeiten und Termine aus Einladungen lesen.

## Einstieg

1. Installiere das Paket in einer selbst gehosteten n8n-Instanz. Für den Entwicklungsstand kannst du lokal ein npm-Paket bauen.
2. Erstelle eine IMAP-Node. Wähle zunächst **Read Only** und beschränke die erlaubten Ordner auf `INBOX`.
3. Prüfe mit **Mailbox → Test Connection** die Verbindung. **List** zeigt die exakten Ordnerpfade an.
4. Importiere [Ungelesene Rechnungen](examples/search.json) und wähle in beiden Nodes deine Zugangsdaten. Das Beispiel sucht nach ungelesenen Nachrichten mit „Rechnung“ im Betreff und einer PDF-Datei in den letzten sieben Kalendertagen.
5. Die zweite Node liefert eine kurze Vorschau. Die Nachricht bleibt ungelesen, solange du **Mark as Read** nicht aktivierst.

![Rechnungssuche mit Testdaten aus GreenMail](docs/search.png)

## Umstieg von 0.1.0

- Zugangsdaten ohne Berechtigungsprofil erhalten **Read Only**. Wähle für bestehende Schreibvorgänge bewusst Assistant oder Full Access aus.
- Die bisherige Operation `delete` heißt **Delete Permanently** und erfordert eine Bestätigung. Für die normale Ablage im Papierkorb nutze **Move to Trash**.
- Die Option **Validate Server Certificate** verwendet weiterhin den gespeicherten Wert `rejectUnauthorized`. TLS 1.2 ist die Mindestversion. Bei deaktiviertem implizitem TLS verlangt die Node STARTTLS.
- Der Verbindungsaufbau und die Inaktivität des Sockets haben getrennte Zeitlimits. Standardmäßig gelten 25 MiB pro Eingabe und maximal 250 Ergebnisse.
- Ungültige Datumsangaben und widersprüchliche Filter erzeugen Fehler. Die Anhangerkennung wertet die MIME-Struktur aus. Kleine Dateien werden unabhängig von der Nachrichtengröße berücksichtigt.
- Verwende den Ordner, die `uid` und die Zeichenkette `uidValidity` gemeinsam. Nach dem Verschieben kann die UID im Ziel anders sein.

## Zugangsdaten

**IMAP API** verwendet Host, Benutzername und Passwort oder ein manuell ausgestelltes XOAUTH2-Token. Üblich sind Port 993 mit implizitem TLS oder Port 143 mit STARTTLS. Manuell hinterlegte Tokens musst du nach Ablauf ersetzen.

Für **Google OAuth2** und **Microsoft OAuth2** registrierst du die in n8n angezeigte Weiterleitungsadresse beim Anbieter. Trage Client-ID, Client-Secret und die E-Mail-Adresse ein und verbinde das Konto. Die Anwendung benötigt IMAP-Zugriff und Offlinezugriff. Wenn die IMAP-Anmeldung abgelehnt wird, fordert die Node über n8n einmal ein neues Token an und versucht die Anmeldung erneut. Prüfe die IMAP-Verbindung zusätzlich mit **Test Connection**.

| Profil | Rechte |
| --- | --- |
| Read Only | Lesen, Suchen, Herunterladen, Kalenderdaten auslesen, Ordnerinformationen und Trigger |
| Assistant | Zusätzlich verschieben, kopieren, archivieren, wiederherstellen, markieren und Entwürfe speichern |
| Full Access | Zusätzlich Papierkorb, Rohdaten anhängen, Ordner verwalten und endgültig löschen |

Bei **Allowed Folders** kommt ein vollständiger Pfad in jede Zeile. Leer bedeutet alle Ordner. Die Liste gilt auch für Ziele, Mehrordnersuche und Trigger. Bei beschränkter Ordnerauswahl sind Umbenennen und Löschen von Ordnern gesperrt, da diese Vorgänge Unterordner betreffen können. Für unterschiedliche Aufgaben kannst du getrennte Zugangsdaten mit eigenen Rechten anlegen.

## Funktionen mit Screenshots

| Bereich | Operationen |
| --- | --- |
| [Lesen](docs/read.png) | Suchen, Zählen, einzelne oder neueste Nachricht abrufen, Konversation finden |
| [Ablage](docs/move.png) | Verschieben, mehrere Nachrichten verschieben, kopieren, archivieren, Papierkorb, wiederherstellen und endgültig löschen |
| [Markierungen und Entwürfe](docs/write.png) | Flag setzen und entfernen, gelesen oder ungelesen markieren, mehrere Nachrichten als gelesen markieren, Entwurf speichern und RFC822 hinzufügen |
| [Ordner](docs/folders.png) | Auflisten, Status, Speicherkontingent, Verbindungstest, erstellen, umbenennen und löschen |
| [Downloads](docs/files.png) | Anhänge auflisten oder herunterladen und EML exportieren |
| [Einladungen](docs/invites.png) | Einladung mit ICS-Text extrahieren, ICS-Datei abrufen, Termindaten lesen, Änderung und Absage erkennen |

### Suche und Ausgabe

Die Felder werden mit UND verknüpft. Für **OR Criteria** verwende zum Beispiel `[{"from":"buchhaltung@example.org"},{"subject":"Rechnung"}]`. Mit **NOT Criteria** kannst du etwa `{"subject":"Mahnung"}` ausschließen. Diese Untergruppen unterstützen serverseitige Suchkriterien. Dateiname und MIME-Typ gelten auf oberster Ebene gemeinsam für denselben Anhang. Wildcards wie `image/*` sind möglich.

**Since** schließt den Starttag ein, **Before** den Endtag aus. Verwende `YYYY-MM-DD`. **Last Days** zählt den heutigen UTC-Kalendertag mit. Bei **Additional Folders** steht je ein zusätzlicher Pfad pro Zeile. In einem Ordner sortiert die Node nach UID, über mehrere Ordner nach internem Datum. **Offset** beginnt bei null und wird nach dem Anhangfilter angewendet. Zwischen Seiten können sich Treffer ändern. **Count** liefert die Gesamtzahl.

**Get Thread** sucht bis zu 20 Kennungen aus Message-ID, In-Reply-To und References in den Mailheadern. Fehlende Verweise oder Teiltreffer können zu unvollständigen oder zusätzlichen Ergebnissen führen.

- **Standard** liefert bei der Suche Metadaten und bei Get den Inhalt. Header sind unabhängig vom Nachrichtentext abrufbar.
- [AI Compact](docs/compact.png) bevorzugt Klartext und wandelt ersatzweise HTML um. Die Vorschau umfasst standardmäßig 500 Zeichen. Separate Anhänge bleiben auf dem Server.
- **Metadata Only** liefert Metadaten einschließlich Dateiinformationen.
- **Full** lädt die vollständige Nachricht und gibt die Anhänge als Binärdaten aus.
- **Raw EML** liefert die Originalnachricht im Binärfeld `data`.

Textbereinigung entfernt bei Bedarf Zitatzeilen und übliche Signaturtrenner. Die Erkennung ist heuristisch. Die bereinigte Ausgabe lässt das ursprüngliche HTML weg. **Download Attachments** lädt die ausgewählten MIME-Teile als Datenstrom in `attachment_0`, `attachment_1` und weitere Felder. Benannte Inline-Dateien und Kalenderteile zählen mit. Bei Überschreitung der Obergrenze schlägt das Eingabe-Item fehl.

### Änderungen im Postfach

Bei Sammelaktionen gibst du UIDs eines Ordners durch Kommas getrennt ein. **Expected UIDVALIDITY** schützt vor veralteten Zuordnungen. Archiv, Entwürfe und Papierkorb können bei entsprechender Serverunterstützung automatisch erkannt werden. Alternativ wählst du den Zielordner aus. **Restore** verwendet standardmäßig INBOX. **Save Draft** versendet keine E-Mail.

Endgültiges Löschen von Nachrichten erfordert UIDPLUS. Beim Verschieben ohne MOVE prüft die Node die Kopierbestätigung vor dem Entfernen der Quelle. Bei einer Kopie ohne UID-Zuordnung meldet sie `unconfirmed`. Prüfe bei einem Fehler beide Ordner vor einem erneuten Versuch. Eine erfolgreiche Entfernung bezieht sich auf den ausgewählten Ordner.

## Trigger

Der [IMAP AI Trigger](docs/trigger.png) unterstützt neue E-Mails, neue ungelesene E-Mails, neue Anhänge, entfernte Nachrichten, geänderte Markierungen und allgemeine Ordneränderungen. Je überwachtem Ordner entsteht eine Verbindung. IDLE wird durch regelmäßige Prüfungen ergänzt. Alternativ kannst du reines Polling wählen. Verbindungsabbrüche führen zu erneuten Verbindungsversuchen mit wachsendem Abstand.

Bei der ersten Aktivierung und nach einem Wechsel von UIDVALIDITY wird der vorhandene Bestand als Ausgangspunkt übernommen. Löschungen und Markierungsänderungen erkennt die Node durch Vergleiche des Ordnerbestands. Das benötigt bei großen Ordnern entsprechend mehr Ressourcen. Änderungen zwischen zwei Prüfungen können zusammenfallen.

Aktive Workflows verwenden den statischen Node-Speicher von n8n. Manuelle Tests beginnen ohne gespeicherten Stand. Die dauerhafte Speicherung hängt vom erfolgreichen Workflow-Lauf ab. Verwende für Folgeschritte einen eindeutigen Schlüssel aus Konto, Ordner, UIDVALIDITY und UID. Berücksichtige bei Änderungen auch das Ereignis und den aktuellen Zustand.

## Vorlagen

- [KI-Assistent](examples/assistant.json) bietet sieben Werkzeuge. Verschieben, Markieren und Papierkorb brauchen eine Freigabe im Chat. Wähle das Sprachmodell und für jedes Werkzeug passende Zugangsdaten. Prüfe vorab, welche E-Mail-Daten an das Modell gehen dürfen.
- [CalDAV Pro](examples/calendar.json) liest Termine und filtert auf neue, einzelne Einladungen. Installiere [CalDAV Pro](https://github.com/Daisytwo/n8n-nodes-caldav-pro) und prüfe den Kalender. Gleiche bei Änderungen und Absagen `eventUid`, Wiederholungs-ID und Versionsnummer mit dem vorhandenen Termin ab.
- [Paperless-ngx](examples/paperless.json) trennt PDFs in einzelne Items auf. Ersetze die Beispieladresse und richte HTTP Header Auth ein.

Alle Vorlagen sind inaktiv. Terminerstellung und Dokumentenupload sind zusätzlich deaktiviert. Rote Hinweise im Beispielbild markieren noch fehlende Zugangsdaten.

![Werkzeuge mit Freigabe im Chat](docs/assistant.png)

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

Installiere das erzeugte npm-Archiv im `nodes`-Verzeichnis einer n8n-Testinstanz und starte sie neu. Für den IMAPS-Test benötigst du Java 21 und [GreenMail 2.1.3](https://repo.maven.apache.org/maven2/com/icegreen/greenmail-standalone/2.1.3/greenmail-standalone-2.1.3.jar) als `greenmail.jar`. Starte nach dem Build `npm run test:imap`. Das Skript prüft die Datei und startet einen temporären lokalen Server auf den Ports 3993 und 8080.

Für npm-Veröffentlichungen muss Trusted Publishing mit `publish.yml` im npm-Projekt eingerichtet sein. Ein veröffentlichtes GitHub-Release mit passendem Versions-Tag startet die Prüfungen und anschließend die Veröffentlichung.

[MIT-Lizenz](LICENSE)
