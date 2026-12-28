# Betrieb mit den eigenen Images

`compose.yml` startet die App mit den Images aus `ghcr.io/noschvie` hinter einem vorhandenen
Nginx Proxy Manager (NPM). Sie gehört nur zu diesem Fork, die Compose-Dateien des Originals bleiben unverändert.

> Die Datei liegt absichtlich nicht im Hauptordner: Docker Compose würde dort `compose.yml` statt der
> `docker-compose.yml` für Entwicklung und Tests verwenden.

## Testinstanz ohne Proxy und HTTPS

Für einen Test im internen Netz genügt der Ordner `test/`. Oberfläche und Server sind dann per `http` über zwei Ports erreichbar.
**Nur mit Testdaten verwenden**, weil Anmeldung und Belege unverschlüsselt übertragen werden.

Voraussetzung: Docker Compose und ein Intel/AMD-Prozessor mit AVX, sonst startet MongoDB nicht.
Der Befehl `grep -o -m1 -w avx /proc/cpuinfo` muss `avx` ausgeben.

1. `test/compose.yml` und `test/.env.example` in ein eigenes Verzeichnis auf der VM kopieren, `.env.example` in `.env` umbenennen.
2. In der `.env` die Adresse der VM (`SERVER`) und die zwei Zufallswerte eintragen.
3. Bei privaten Images `docker login ghcr.io -u Noschvie` ausführen, siehe Schritt 3 unter „Einrichten mit Nginx Proxy Manager“.
4. Verzeichnisse anlegen und starten:

   ```sh
   mkdir -p volumes/db volumes/redis
   docker compose up -d
   docker compose ps
   ```

5. Für die erste Anmeldung `docker compose logs backend` aufrufen und den **SignIn Link** im Browser öffnen.
   Die Oberfläche liegt unter `http://<SERVER>:5000`. Die Ports 5000 und 8000 müssen im Netz erreichbar sein.

Ohne HTTPS sperrt der Browser Passkeys, Push-Benachrichtigungen, die Installation als App und die Schaltflächen zum Kopieren.

## Einrichten mit Nginx Proxy Manager

Voraussetzung: Docker Compose, ein NPM auf demselben Docker-Host und zwei Adressen (Subdomains), die auf ihn zeigen.

1. `compose.yml` und `.env.example` in ein eigenes Verzeichnis auf dem Server kopieren, `.env.example` in `.env` umbenennen.
2. In der `.env` das Docker-Netz des NPM, die beiden Adressen und die zwei Zufallswerte eintragen.
   Das Netz zeigt `docker network ls`, mit einem Standard-Setup heißt es oft `<ordnername>_default`.
3. Sind die Images privat, einmalig anmelden. Als Passwort dient ein GitHub-Token (classic) mit dem Recht `read:packages`.

   ```sh
   docker login ghcr.io -u Noschvie
   ```

4. Die Datenverzeichnisse anlegen, und zwar als der Benutzer, dem die Dateien gehören sollen:

   ```sh
   mkdir -p volumes/db volumes/redis
   ```

   MongoDB und Redis laufen mit UID und GID 1000. Zeigen `id -u` und `id -g` etwas anderes,
   die Werte als `USER_ID` und `GROUP_ID` in die `.env` eintragen.

5. Starten und den Status prüfen:

   ```sh
   docker compose up -d
   docker compose ps
   ```

## Daten

Alle Daten liegen neben der `compose.yml` und gehören dem Benutzer aus `USER_ID` und `GROUP_ID`.

| Verzeichnis       | Inhalt                                        |
| ----------------- | --------------------------------------------- |
| `./volumes/db`    | MongoDB mit allen Abrechnungen und Belegen    |
| `./volumes/redis` | Warteschlange für E-Mails und andere Aufgaben |

Nach einer Änderung dieser Werte die vorhandenen Dateien anpassen: `sudo chown -R <uid>:<gid> volumes`.
`./volumes/db` nicht im laufenden Betrieb kopieren, für Sicherungen `mongodump` verwenden (siehe unten).

## Nginx Proxy Manager

Zwei Proxy Hosts anlegen:

| Domain Names (Beispiel)       | Scheme | Forward Hostname      | Port   |
| ----------------------------- | ------ | --------------------- | ------ |
| `reisekosten.example.com`     | `http` | `abrechnung-frontend` | `8080` |
| `reisekosten-api.example.com` | `http` | `abrechnung-backend`  | `8000` |

- Unter **SSL** für beide ein Zertifikat wählen und **Force SSL** einschalten. Ohne HTTPS funktioniert die Anmeldung nicht.
- **Cache Assets** ausgeschaltet lassen. Sonst liefert der NPM nach Updates oder Änderungen der Adressen veraltete Dateien aus.
- Die Adressen müssen genau mit `VITE_FRONTEND_URL` und `VITE_BACKEND_URL` übereinstimmen.

Die App veröffentlicht selbst keine Ports auf dem Host. Läuft der NPM auf einem anderen Rechner,
braucht es stattdessen `ports` bei `abrechnung-frontend` und `abrechnung-backend`.

## Erste Anmeldung, Sicherung und Wiederherstellung

Es gilt das [Handbuch](https://david-loe.github.io/abrechnung/) des Originals. Die Dienste `db`, `redis` und `worker` heißen gleich,
statt `backend` und `frontend` ist `abrechnung-backend` und `abrechnung-frontend` zu verwenden.

**Abweichung vom Handbuch:** Die Probe einer Wiederherstellung unbedingt in einem eigenen Verzeichnis ausführen,
mit Kopien von `compose.yml` und `.env` und neuen, leeren Verzeichnissen unter `volumes/`. Ein anderer Projektname
mit `-p` genügt hier nicht, weil er im selben Verzeichnis dieselben Daten unter `./volumes/db` verwendet.

## Update

1. Datenbank sichern. Datenmigrationen laufen beim Start automatisch und lassen sich nur über eine Sicherung zurücknehmen.
2. `IMAGE_TAG` in der `.env` auf den neuen Stand (`sha-…`) setzen.
3. `docker compose pull && docker compose up -d`
