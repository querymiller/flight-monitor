# flight-monitor

Überwacht ausgewählte Eurowings-Verbindungen auf Google Flüge. Das Projekt speichert ausschließlich echte, von der Seite ausgelesene Preise.

## Struktur

- `config.json`: Strecke, Daten, Fluggesellschaft, Uhrzeiten und Ausgangspreise.
- `src/monitor.js`: öffnet Google Flüge mit Playwright, liest den Seitentext und aktualisiert die Historie.
- `data/history.json`: dauerhaft gespeicherte Läufe und Preisänderungen.
- `test/monitor.test.js`: kleine Tests ohne erfundene Flugpreise.
- `.github/workflows/monitor.yml`: sechs-stündlicher und manueller GitHub-Actions-Lauf.

## Lokal einrichten

1. Node.js 22 und npm installieren.
2. Im Projektordner `npm ci` ausführen.
3. Browser installieren: `npx playwright install chromium`.
4. `npm run check` ausführen.

Die in der Anfrage angegebene Google-Flüge-URL enthält `********` und ist dadurch nicht vollständig/valide. `config.json` verwendet deshalb eine vollständige Google-Flüge-Such-URL als Startpunkt; Google kann Suchparameter oder die Seitenstruktur ändern. Wenn Google eine andere Suchseite erwartet, ersetzen Sie `url` durch die vollständige URL aus Ihrem Browser.

## Ergebnisse und Grenzen

Ein Lauf schreibt nur dann Daten, wenn Google Flüge erreichbar ist und beide konfigurierten Uhrzeiten samt Fluggesellschaft und Preis erkannt werden. CAPTCHA-/Bot-Schutz oder fehlende Verbindungen führen zu einer verständlichen Fehlermeldung; das Projekt umgeht keinen Zugriffsschutz. Google kann die Seitentexte oder das Seitenformat ändern.

## Dauerhafte Speicherung auf GitHub

Der Workflow besitzt Schreibrecht für den Inhalt und committet `data/history.json` zurück in denselben Branch. Dadurch bleibt die Historie zwischen Läufen erhalten. GitHub Actions können je nach Repository-Einstellung für Forks oder externe Beiträge zusätzliche Berechtigungen benötigen.
