# Schmi3de Print – Einrichtung

Schmi3de Print ist eine installierbare Web-App (PWA) für Chrome auf Android. Sie spricht den MUNBYN RW403B direkt per Bluetooth an. Ein PC ist nicht nötig, es fallen keine Kosten an.

## 1. App online stellen (einmalig, ca. 10 Minuten, kostenlos)

Bluetooth funktioniert im Browser nur über eine sichere https-Adresse. Am einfachsten geht das mit GitHub Pages, auch direkt am Handy in Chrome:

1. Auf github.com ein kostenloses Konto anlegen.
2. Oben rechts **+ → New repository** wählen, als Namen `schmi3de-print` eingeben, **Public** auswählen und auf **Create repository** tippen.
3. Auf **uploading an existing file** tippen und **alle Dateien aus der ZIP-Datei** auswählen (zuerst in der Dateien-App entpacken). Danach **Commit changes** tippen.
4. Unter **Settings → Pages → Branch: main / (root) → Save** speichern.
5. Nach etwa einer Minute ist die App erreichbar unter `https://DEINNAME.github.io/schmi3de-print/`.

Hinweis: Der Code ist dann öffentlich sichtbar. Deine Daten sind es nicht: Etiketten, Historie und Zugangsdaten bleiben ausschließlich auf deinem Handy.

## 2. Auf dem Handy installieren

1. Die Adresse in **Chrome** öffnen.
2. Über das Menü ⋮ **App installieren** (bzw. **Zum Startbildschirm hinzufügen**) wählen.
3. Die App über das neue Symbol starten. Erst danach erscheint sie im **Teilen**-Menü.

## 3. Bluetooth-Test (zuerst!)

1. Die MUNBYN-App schließen, damit sie den Drucker nicht belegt.
2. In Schmi3de Print **Drucker → Suchen (Bluetooth LE)** tippen und den RW403B auswählen.
   Erscheint er nicht: **Alle Geräte in der Suche zeigen** aktivieren und erneut suchen. Klappt es dann immer noch nicht, **Suchen (Bluetooth Classic)** versuchen.
3. **Kleiner Test** tippen. Es sollte ein Etikett mit Rahmen, „Schmi3de Print“ und einem Barcode kommen.
4. Dann **Vollformat-Test 4×6** drucken: Der Rahmen muss rundum sichtbar sein.

Kommt nichts oder nur Zeichensalat: **Sprache auf ZPL** umstellen und den Test wiederholen. Bricht das Etikett mittendrin ab: **Schreibmodus „Sicher“** wählen oder die **Paketgröße auf 100** setzen. Wenn gar nichts hilft, unter **Protokoll** auf **Protokoll kopieren** tippen und mir den Text schicken.

## 4. Etiketten ohne jede weitere Einrichtung drucken

In der Gmail-App die GLS-PDF öffnen oder lange antippen, dann **Teilen → Schmi3de Print** wählen. Das Etikett wird erkannt, zugeschnitten, gedreht und eingereiht.

## 5. Gmail-Automatik (optional, einmalig ca. 15 Minuten)

Damit die App selbst im Postfach suchen darf, brauchst du eine kostenlose Google-Client-ID:

1. console.cloud.google.com öffnen und ein neues Projekt „Schmi3de Print“ anlegen.
2. **APIs & Dienste → Bibliothek → Gmail API → Aktivieren**.
3. **OAuth-Zustimmungsbildschirm** einrichten: Bei Google Workspace **Intern** wählen, sonst **Extern** und unter **Testnutzer** die eigene Adresse eintragen.
4. **Anmeldedaten → Anmeldedaten erstellen → OAuth-Client-ID**, Typ **Webanwendung**. Unter **Autorisierte JavaScript-Quellen** `https://DEINNAME.github.io` eintragen.
5. Die Client-ID in der App unter **Einstellungen → Gmail** einfügen und auf **Mit Google anmelden** tippen.

Die App liest Gmail nur lesend und speichert kein Passwort. Das Zugriffstoken liegt nur im Arbeitsspeicher und läuft nach einer Stunde ab. Danach meldet die App dich mit einem Tippen erneut an.

Der Suchfilter ist voreingestellt auf: `has:attachment filename:pdf (from:gls OR subject:GLS) newer_than:14d`. Du kannst ihn in den Einstellungen anpassen.

## 6. Befehle per Text, Sprache und KI

**Befehlsfeld oder Mikrofon** oben in der App. Die Befehle werden lokal erkannt, regelbasiert und ohne Datenübertragung:
- Drucke alle neuen GLS-Etiketten
- Drucke das Etikett für Kunde Müller
- Drucke das letzte Versandetikett erneut
- Zeige mir alle noch nicht gedruckten Etiketten
- Wie viele Pakete sind versandfertig?

**Links**, die du einer KI geben oder auf den Startbildschirm legen kannst:
- `https://DEINNAME.github.io/schmi3de-print/?aktion=gls`
- `…/?aktion=nochmal`, `…/?aktion=offen`, `…/?aktion=status`
- `…/?befehl=Drucke das Etikett für Kunde Müller`

Wenn du lange auf das App-Symbol drückst, erscheinen die Verknüpfungen „Neue GLS-Etiketten drucken“ und „Letztes Etikett erneut drucken“.

**Fernbefehle (experimentell):** Unter Einstellungen findest du einen geheimen ntfy-Kanal. Eine Nachricht `GEHEIMWORT Drucke alle neuen GLS-Etiketten` an `https://ntfy.sh/KANALNAME` löst den Druck aus. Das klappt nur, solange die App geöffnet ist und **Vollautomatisch** an ist. Als Antwort kommen nur Zahlen zurück, keine Adressen.

## Grenzen der Web-App

- Gedruckt wird nur, solange die App offen ist. Für Dauerbetrieb **Bildschirm wach halten** aktivieren und das Handy ans Ladegerät hängen.
- Ein KI-Chat kann nicht von sich aus auf den Drucker zugreifen, solange die App geschlossen ist. Dafür ist eine native Android-App mit Hintergrunddienst nötig (Stufe 2).
