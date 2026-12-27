# Betrieb mit den eigenen Images

`compose.yml` startet die App mit den Images aus `ghcr.io/noschvie` hinter einem vorhandenen
Nginx Proxy Manager (NPM). Sie gehört nur zu diesem Fork, die Compose-Dateien des Originals bleiben unverändert.

> Die Datei liegt absichtlich nicht im Hauptordner: Docker Compose würde dort `compose.yml` statt der
> `docker-compose.yml` für Entwicklung und Tests verwenden.

## Einrichten

Voraussetzung: Docker Compose, ein NPM auf demselben Docker-Host und zwei Adressen (Subdomains), die auf ihn zeigen.

1. `compose.yml` und `.env.example` in ein eigenes Verzeichnis auf dem Server kopieren, `.env.example` in `.env` umbenennen.
2. In der `.env` das Docker-Netz des NPM, die beiden Adressen und die zwei Zufallswerte eintragen.
   Das Netz zeigt `docker network ls`, mit einem Standard-Setup heißt es oft `<ordnername>_default`.
3. Sind die Images privat, einmalig anmelden. Als Passwort dient ein GitHub-Token (classic) mit dem Recht `read:packages`.

   ```sh
   docker login ghcr.io -u Noschvie
   ```

4. Starten und den Status prüfen:

   ```sh
   docker compose up -d
   docker compose ps
   ```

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

## Update

1. Datenbank sichern. Datenmigrationen laufen beim Start automatisch und lassen sich nur über eine Sicherung zurücknehmen.
2. `IMAGE_TAG` in der `.env` auf den neuen Stand (`sha-…`) setzen.
3. `docker compose pull && docker compose up -d`
