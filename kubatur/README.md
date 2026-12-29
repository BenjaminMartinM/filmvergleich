# Kubatur

3D-Modellierer für den Browser nach dem Prinzip von SketchUp: zeichnen, Flächen herausziehen, fertig ist der Körper.

**Starten:** Ordner herunterladen und `index.html` doppelklicken. Es gibt nichts zu installieren, und es funktioniert ohne Internet.
Das Modell wird laufend im Browser gesichert. Über Datei → Sichern entsteht eine Datei zum Aufheben und Weitergeben.

Werkzeuge: Linie, Bogen, Rechteck, Kreis, Vieleck, Versatz, Drücken/Ziehen, Verschieben und Kopieren, Drehen, Skalieren, Radieren, Einfärben, Messen, Gruppen.
Export als STL (3D-Druck), OBJ und PNG. Alle Tasten zeigt `?`.

| Datei | Inhalt |
| --- | --- |
| `kernel.js` | Geometrie: Punkte, Kanten, Flächen, Drücken/Ziehen, Verschieben, Gruppen |
| `view.js` | Kamera, WebGL-Darstellung, Treffertests |
| `app.js` | Werkzeuge, Fangen, Menüs, Dateien |
| `earcut.min.js` | Dreieckszerlegung von [Mapbox](https://github.com/mapbox/earcut), ISC-Lizenz |

Geometrie prüfen: `node --test kernel.test.js`
