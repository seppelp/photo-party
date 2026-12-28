# 🎉 Photo Party

**Selbst gehostetes Foto-Teilen für Hochzeiten, Geburtstage und Feiern** – Gäste teilen ihre Fotos auf einer passwortgeschützten Seite pro Feier, spielen **Foto-Aufgaben** mit Aufgaben, und alles erscheint live in einer **Diashow** auf der Leinwand. Keine App, keine Gäste-Konten, dein eigener Server.

🇬🇧 [English version](README.md) · ☕ [Projekt per PayPal unterstützen](https://paypal.me/sprinz)

## Funktionen

**Für Gäste**
- Pro Feier eine leicht eintippbare Subdomain (`lisa-tim.party.example.com`) mit Passwort; der QR-Code auf den Tischkarten enthält es schon – scannen, Namen eingeben, fertig
- **Foto-Aufgaben:** Jeder Gast sieht 3–5 Aufgaben (einstellbar). Mit einem Foto erledigen, Punkte sammeln, sofort kommt eine neue. Einzelne Aufgaben tauschen oder alle neu mischen. Aufgaben mit *nur einmal* verschwinden für alle, sobald jemand sie erledigt hat; spätere Fotos dazu werden noch angenommen, Punkte gibt es aber nur für das erste. Gäste können eigene Aufgaben anlegen. **Rekord-Aufgaben** (ältester Gast, längste Ehe, weiteste Anreise …): Gäste geben einen Wert an, der beste Wert hält den Rekord und die Punkte – überbieten ist jederzeit erlaubt. Rangliste mit Siegerpodest. **„Foto mit …“:** ein eigener Bereich zeigt jedem Gast eine einstellbare Anzahl Namen anderer angemeldeter Gäste – nicht tauschbar, selten Fotografierte zuerst. Jedes Paar zählt einmal und bringt beiden Punkte; wer zusammen ein Foto hat, bekommt sich gegenseitig nicht mehr vorgeschlagen. Melden mehrere Gäste jemanden als „nicht mehr da“, verschwindet die Person aus allen Listen – bis sie wieder aktiv ist. Je Feier einstellbar, ob Gäste bei den Aufgaben oder bei „Fotos teilen“ starten.
- **Blitz-Challenges:** Du startest in der Verwaltung live eine Aufgabe für alle („Alle mit Sonnenbrille!“, Dauer und Bonuspunkte einstellbar). Sie erscheint sofort als Banner mit Countdown bei allen Gästen und groß in der Diashow; jeder Gast bekommt den Bonus einmal.
- **Tisch-Teams:** Gäste wählen beim Anmelden (oder später im Menü) ihren Tisch; neben der Einzelwertung gibt es eine Tisch-Rangliste – auch in der Diashow.
- **Grüße an die Gastgeber:** Gäste schreiben einen Gruß, gern mit Foto. Grüße laufen live in der Diashow zwischen den Fotos und werden in der Verwaltung zum druckbaren Gästebuch (bzw. PDF).
- **Videos** (optional, je Feier): Gäste laden neben Fotos auch Videos beliebiger Länge hoch, in Teilen und fortsetzbar. Der Aufnahmeort wird entfernt, das Aufnahmedatum bleibt; Videos, die nicht jeder Browser abspielt (iPhone-HEVC, HDR, 4K), bekommen im Hintergrund zusätzlich eine H.264-Fassung, das Original bleibt zum Herunterladen. Ein Platzlimit je Feier (Standard 100 GB) gilt für alle Videos zusammen. In der Diashow laufen sie stumm, je höchstens 30 Sekunden. Braucht `ffmpeg` (im Docker-Image enthalten; sonst `FFMPEG_PATH` setzen).
- **Selfies:** Beim Anmelden oder später übers Profil kann jeder freiwillig ein Selfie machen – es erscheint als Avatar, z. B. auf den „Foto mit …“-Karten und in der Rangliste.
- **Alles schaltbar:** Foto-Aufgaben, Rekord-Jagd, „Foto mit …“, Blitz-Challenges, Rangliste, Tisch-Teams und Grüße lassen sich je Feier einzeln ein- und ausschalten.
- **QR-Code für den 3D-Druck:** 3MF mit Platte und Code (plus Beschriftung) als zwei Teile. Standard: *bündig* – der Code liegt plan in den ersten 2 Schichten, die Unterseite ist die Schauseite (für Mehrfarbsysteme wie AMS). Alternativ *erhaben* mit genau einem Farbwechsel für jeden Drucker. Die Verwaltung zeigt Vorschau und Maße.
- **Massen-Upload:** Hunderte Fotos auf einmal auswählen. Warteschlange mit Fortschritt, 2 parallel, automatische Wiederholung bei Funkloch, Duplikaterkennung (SHA-256), Bildschirm bleibt an. Aufgaben-Fotos werden im Browser zwischengespeichert (IndexedDB) und überleben ein Neuladen.
- Fotos werden im Browser verkleinert (Standard 3000 px, ca. 1–2 MB). Der Server entfernt **alle Metadaten inkl. GPS** und erzeugt Vorschaugrößen.
- Optionaler **Kommentar** je Foto (nachträglich änderbar)
- Galerie mit Filtern **Alle · Aufgaben · Geteilt · Fotobox · Meine**, Großansicht mit Wischen, Download, eigene Fotos löschen, Live-Aktualisierung
- **Live-Diashow** für Beamer/TV mit QR-Code, Passwort und Top 5 der Rangliste; neue Fotos kommen zuerst. Läuft ohne Namen: über einen geheimen Diashow-Link aus der Verwaltung oder nur mit dem Feier-Passwort – und darf dann nur anzeigen.

**Für dich (Verwaltung)**
- Beliebig viele Feiern gleichzeitig, jede mit eigenen Texten, Farben, Schrift, Titelbild und Passwort
- Einstellungen je Feier: wer sieht was (alle Fotos / nur eigene), Freigabe vor Veröffentlichung, Download erlaubt, Upload-Ende, Anzahl Aufgaben, Diashow-Tempo
- **Aufgaben-Bibliothek** mit Pools (Hochzeit, Party, Geburtstag, Firmenfeier – über 70 Aufgaben dabei), die beim Anlegen in die Feier kopiert werden
- Moderation (freigeben, ausblenden, löschen), Gäste sperren, ZIP aller Fotos (streamend, ZIP64)
- **Tischkarten zum Drucken** (4× A6 auf A4) und Aushang (A4) mit QR-Code
- **Gastgeber-Zugänge je Feier** (z. B. fürs Brautpaar): sehen nur ihre Feier, dürfen moderieren, Aufgaben/Texte/Design pflegen und das ZIP laden – aber nicht Adresse oder Gäste-Passwort ändern
- **Fotobox-Abgleich:** Lädt deine Fotobox schon in eine Web-Galerie hoch (z. B. [Photobooth](https://photoboothproject.github.io/) per FTP), übernimmt Photo Party jede Minute die neuen Bilder – ohne zweiten Upload von der Box. Alternativ kann die Box direkt an die API senden.

- **Moderne Oberfläche mit Darkmode** (Hell/Dunkel/Auto) für Gäste und Verwaltung; Feierfarben werden je Modus automatisch angepasst, damit alles lesbar bleibt

## Technik

Node.js 24 (TypeScript, direkt ausgeführt – kein Build-Schritt), eingebautes `node:sqlite`, [sharp](https://sharp.pixelplumbing.com/) für Bilder, [qrcode](https://github.com/soldair/node-qrcode). Im Browser schlichtes HTML/CSS/JS ohne Framework. Ein Container, eine SQLite-Datei plus Bildordner.

```
src/        Server (Routing, Datenbank, Aufgaben, Bilder, Fotobox-Abgleich, ZIP)
web/guest/  Gäste-Seiten und Diashow
web/admin/  Verwaltung und Druckkarten
deploy/     Docker Compose und Caddy-Beispiel
test/       Unit-Tests (node --test)
```

## Lokal starten

```bash
npm install
npm run dev                                   # http://party.localhost:8097
DATA_DIR=./data node src/cli.ts add admin     # Verwaltungskonto anlegen
npm test
```

`*.localhost` zeigt in aktuellen Browsern auf 127.0.0.1, daher funktioniert `http://meine-feier.party.localhost:8097` direkt.

## Betrieb (Docker + Caddy)

Voraussetzungen: ein Server mit Docker, ein Reverse Proxy mit automatischem TLS (im Beispiel [Caddy](https://caddyserver.com/)) und eine Domain, bei der du einen Wildcard-Eintrag anlegen kannst.

1. **DNS:** `A party.example.com → <Server-IP>` und `A *.party.example.com → <Server-IP>`.
2. **Code und Einstellungen:**
   ```bash
   git clone https://github.com/seppelp/photo-party.git /srv/photo-party
   cd /srv/photo-party/deploy
   cp .env.example .env          # BASE_DOMAIN, DATA_PATH, PROXY_NETWORK … eintragen
   sudo install -d -o 1000 -g 1000 /srv/data/photo-party
   docker compose up -d --build
   ```
3. **Caddy:** die Blöcke aus [`deploy/Caddyfile.example`](deploy/Caddyfile.example) übernehmen. Zertifikate für Feier-Subdomains werden beim ersten Aufruf geholt (*On-Demand-TLS*); Caddy fragt vorher die App (`/caddy-ask`), daher bekommen nur existierende, aktive Feiern eins.
4. **Verwaltungskonto:** `docker exec -it party node src/cli.ts add admin`
5. `https://party.example.com` öffnen und die erste Feier anlegen.

**Update:** `git pull && docker compose up -d --build` (im Ordner `deploy/`).

### Einstellungen (`deploy/.env`)

| Variable | Standard | Bedeutung |
|---|---|---|
| `BASE_DOMAIN` | – (Pflicht) | Domain der Verwaltung; Feiern unter `<adresse>.<BASE_DOMAIN>` |
| `DATA_PATH` | `./data` | Ordner für Datenbank und Bilder (Besitzer uid 1000) |
| `PROXY_NETWORK` | `proxy` | Externes Docker-Netz deines Reverse Proxys |
| `BOX_GALLERY_HOSTS` | leer (aus) | Kommagetrennte Hosts, deren Fotobox-Galerien abgeglichen werden dürfen (nur https) |
| `BOX_SYNC_SECONDS` | `60` | Takt des Fotobox-Abgleichs |
| `DB_SNAPSHOT_MINUTES` | `60` | Konsistente Kopie der Datenbank nach `backup/party.db` alle N Minuten (0 = aus) |
| `PROCESS_SLOTS` | `3` | Gleichzeitig verarbeitete Bilder (schlimmstenfalls ca. 250 MB RAM je Platz) |
| `MEM_LIMIT` | `1g` | Speichergrenze des Containers |
| `TZ` | `Europe/Berlin` | Zeitzone (für die Dateinamen der Fotobox) |

### Fotobox-Abgleich

Den Galerie-Link der Box in den Einstellungen der Feier eintragen (*Design & Einstellungen → Fotos & Galerie*). Die App liest diese Seite jede Minute, nimmt alle Bilder, die unter `<galerie>/images/` verlinkt sind, und übernimmt neue als *Fotobox*-Fotos (höchstens 40 je Durchlauf). Bereits gesehene Dateinamen werden gemerkt, gelöschte Fotos kommen also nicht wieder. Dateinamen wie `20261220_213015.jpg` (Photobooth-Standard) dienen als Aufnahmezeit.

Stattdessen direkt hochladen: `POST https://<adresse>.<BASE_DOMAIN>/api/box/upload` mit `Authorization: Bearer <token>` und dem Bild als Body (Token in der Übersicht der Feier).

## Daten, Sicherung, Datenschutz

- Alles liegt in `DATA_PATH`: `party.db` (SQLite, WAL) und `events/<id>/{full,preview,thumb}/`. Den Ordner sichern: Die App legt stündlich eine konsistente Kopie der Datenbank unter `backup/party.db` ab (`DB_SNAPSHOT_MINUTES`) – diese Datei plus `events/` sichern, nicht die laufende `party.db` samt WAL.
- In den Originalen bleiben nur Aufnahmedatum und Kamera erhalten, alle anderen Metadaten werden entfernt. Der Aufnahmeort (GPS) bleibt nur, wenn die Feier das einschaltet, und nur bei Fotos im Umkreis von 1 km um die Location – Fotos von zu Hause oder aus dem Urlaub verlieren ihn. Vorschauen und Thumbnails haben keine Metadaten. Gästenamen sind, was Gäste eintippen. Eine gelöschte Feier entfernt alle ihre Fotos und Daten.
- Gäste-Passwörter liegen bewusst im Klartext (sie stehen auf den Tischkarten); Passwörter von Verwaltung und Gastgebern sind mit scrypt gehasht. Anmeldeversuche werden gebremst, schreibende Anfragen sind gegen CSRF geschützt.

## Lizenz

Photo Party ist **für private und nicht-kommerzielle Nutzung kostenlos**, unter der [PolyForm Noncommercial License 1.0.0](LICENSE): die eigene Hochzeit, der Geburtstag oder die Vereinsfeier, Ausprobieren, Weiterbasteln als Hobby. Wer es weitergibt, verändert oder unverändert, muss die Datei [NOTICE](NOTICE) und die Nennung des Urhebers beilegen:

> Photo Party – © 2026 Sebastian Prinz – https://github.com/seppelp/photo-party

**Kommerzielle Nutzung braucht eine kostenpflichtige Lizenz.** Dazu zählt, Photo Party als bezahlten Dienst anzubieten, es in einem Unternehmen einzusetzen (Fotobox-Verleih, Eventagentur, Fotograf, Location) oder es zu verkaufen. Schreibt an [s.github@lahntal.net](mailto:s.github@lahntal.net), dann finden wir eine faire Gebühr.

## Unterstützen

Für private Nutzung ist Photo Party kostenlos. Wenn es deine Feier schöner gemacht hat, freue ich mich über einen Kaffee per **[PayPal (paypal.me/sprinz)](https://paypal.me/sprinz)** ☕ – danke!

Fehler und Ideen: [GitHub Issues](https://github.com/seppelp/photo-party/issues).
