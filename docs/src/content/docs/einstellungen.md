---

title: Anmeldung und allgemeine Einstellungen
description: Richte die Anmeldung ein und lege fest, welche Projekte, Rechte und Abrechnungsarten das Team nutzen kann.
sidebar: { label: "Allgemeine Einstellungen" }
---

Mit dem Recht **Administrator** findest du unter **Konfiguration** die allgemeinen Einstellungen, [Reiseregeln](../reiseeinstellungen/) und [Druckeinstellungen](../druckeinstellungen/). Speichere deine Änderungen in jedem Bereich einzeln.

## Anmeldung und E-Mail einrichten

Öffne **Verbindungseinstellungen**. Verwende die Zugangsdaten und Adressen, die du von eurer IT erhalten hast.

| Anmeldeart             | Was du einrichtest                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E-Mail mit Anmeldelink | Hinterlege unter **SMTP** Server, Port, Absenderadresse und die passende Anmeldung. Prüfe am Benutzerkonto **Magic Login Email**. An diese Adresse geht der Link. |
| Microsoft              | Trage Client-ID, Client-Secret und die Tenant-ID eurer Organisation ein. Hinterlege die angezeigte Callback-URL bei der registrierten Anwendung.                  |
| OpenID Connect (OIDC)  | Hinterlege Server, Client-ID und Client-Secret. Verwende beim Anbieter die angezeigte Callback-URL und die Bereiche `openid email profile`.                       |
| LDAP                   | Trage URL und Bind-Daten ein. Prüfe Suchbasis, Filter und die Zuordnung von Benutzerkennung, Name und E-Mail-Adresse anhand eines Testkontos.                     |

Unter **Anzeigeeinstellungen** legst du Sprache, Symbole, Hilfekontakte und die sichtbaren Anmeldemöglichkeiten fest. Aktiviere hier auch Passkeys, wenn ihr sie verwenden möchtet. Die Personen richten ihre Passkeys anschließend in den [Benutzereinstellungen](../erste-schritte/) ein.

**Microsoft** – Als Tenant-ID sind `common`, `organizations` und `consumers` nicht erlaubt, weil sie Konten fremder Organisationen zulassen.

**Zuordnung der Konten** – Bei der ersten Anmeldung über Microsoft, OIDC oder LDAP verbindet die App ein vorab angelegtes Konto mit derselben E-Mail-Adresse. Danach zählt nur noch die Kennung des Anbieters. Erhält eine andere Person später dieselbe E-Mail-Adresse, lehnt die App deren Anmeldung ab: Ändere zuerst die Adresse des alten Kontos. Hat dieselbe Person eine neue Kennung bekommen, leere unter **Benutzer** das Feld mit der alten Kennung, zum Beispiel **Microsoft ID**. Meldet ein OIDC-Anbieter die Adresse als unbestätigt, verbindet die App sie nicht mit einem bestehenden Konto.

**Funktionstest** – Melde dich in einem privaten Browserfenster mit einem Testkonto an. Prüfe anschließend dessen Namen und Rechte. Bei einem fehlenden Anmeldelink kontrolliere zuerst die hinterlegte Adresse und dann unter [Worker-Jobs](../integrationen/) den Mailversand.

## Projekte und Rechte

Öffne **Konfiguration → Einstellungen**. Die ersten beiden Schalter betreffen die Projektauswahl beim Einreichen.

| Einstellung                                          | Was bewirkt ein Häkchen?                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Benutzer können ALLE Projekte sehen                  | Wer nur einreicht, hat die freie Projektwahl. Ohne Haken stehen nur die zugewiesenen Projekte zur Auswahl.                                                |
| Projektnamen nur bei zugewiesenen Projekten anzeigen | Bei freier Auswahl erscheint für andere Projekte nur die Kennung, etwa `001`. Das Projekt bleibt auswählbar.                                              |
| Standard Zugriffsrechte                              | Neue Konten erhalten die ausgewählten [Rechte](../berechtigungen/). Bestehende Konten änderst du unter **Benutzer**.                                      |
| Abrechnungsarten deaktivieren                        | Auf **Home** verschwindet der angekreuzte Bereich. Die bisherigen Vorgänge bleiben erhalten. Bei einer neuen Installation sind Krankenkosten deaktiviert. |

Wer genehmigt, abschließend prüft, bucht, Benutzer und Projekte anlegt oder die App verwaltet, sieht weiterhin die vollständige Projektliste. Zuständigkeiten begrenzt du über [Betreute Projekte](../berechtigungen/#welche-projekte-sieht-die-person).

Für **Krankenkosten** entfernst du den Haken bei **Abrechnungsarten deaktivieren**, hinterlegst unter **Krankenversicherungen** Namen und E-Mail-Adresse und vergibst die passenden Rechte.

## Vorschüsse, Belege und Wechselkurse

- **Passende Vorschüsse automatisch auswählen** trägt offene, genehmigte Vorschüsse der Person für das gewählte Projekt vorab ein. Bei einer Auslagenabrechnung in Fremdwährung müssen sie zur Währung passen. Die Auswahl lässt sich vor dem Speichern ändern.
- **Uploadtoken Ablaufzeit** bestimmt, wie lange der QR-Code für den [Handyupload](../belege/#der-bon-liegt-neben-der-tastatur) gilt. Die Vorgabe von 600 Sekunden entspricht zehn Minuten. Bei `0` läuft der Code sofort ab.
- **Wechselkursanbieter** legt die Quelle für die Umrechnung in Euro fest. **Frankfurter** fragt den Kurs für den jeweiligen Tag ab, **InforEuro** den Monatskurs. Prüfe unter **Währungen**, ob die benötigten Währungen vorhanden sind.

## Wer darf abgeschlossene Vorgänge löschen?

Ab **Prüfung abgeschlossen** lassen sich Reisen, Auslagen und Krankenkosten nicht mehr löschen. Das gilt für die Person selbst, für die Prüfung und für die **Admin Tools**, auch nach der Buchung. Davor können alle drei löschen.

Einen genehmigten Vorschuss kann die genehmigende Stelle nur löschen, solange er weder ausgezahlt noch verrechnet ist. Dasselbe gilt für die **Admin Tools**.

Gebuchte Vorgänge entfernt nur die [automatische Löschung](../aufbewahrung/) nach der eingestellten Frist.
