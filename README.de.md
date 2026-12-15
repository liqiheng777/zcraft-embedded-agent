<div align="center">

<img src="brand/icon-256.png" width="96" alt="ZCraft logo">

# ZCraft

**Ein quelloffener, lokal laufender KI-Agent für die Embedded-Entwicklung – von der Anforderung bis zur auf echter Hardware verifizierten Firmware.**

[English](README.md) · [简体中文](README.zh-CN.md) · Deutsch

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)
![Electron](https://img.shields.io/badge/Electron-45-47848F)
![UI](https://img.shields.io/badge/UI-中文%20%7C%20English%20%7C%20Deutsch-success)

</div>

---

ZCraft ist ein Desktop-Agent für Mikrocontroller-Projekte (STM32, GD32, 8051/STC, Arduino/AVR, ESP32). Sie beschreiben, was die Platine tun soll. ZCraft plant die Arbeit, schreibt den Code und baut ihn mit einer echten Toolchain. Danach flasht es den Chip, liest die serielle Schnittstelle aus und prüft das Ergebnis. **Eine Aufgabe gilt erst als erledigt, wenn es einen Nachweis gibt, dass sie funktioniert.**

Alles läuft auf Ihrem Rechner. Es gibt keinen ZCraft-Server, kein Konto, keine Telemetrie und keinen Update-Kanal. Sie verwenden Ihren eigenen Modell-Endpunkt, also jede **Anthropic-Messages-kompatible** API: DeepSeek, Kimi, GLM, Anthropic oder ein eigenes Gateway. Ihr API-Schlüssel wird verschlüsselt auf Ihrem Gerät gespeichert.

> **Warum das kein bloßer API-Wrapper ist.** Das Sprachmodell ist nur eine Komponente. Der Großteil der Codebasis ist die Technik darum herum: rund 30 000 Zeilen JavaScript im Hauptprozess, rund 10 000 Zeilen UI, über 80 Domänen-Tools, etwa 500 Unit-Tests und 39 End-to-End-Szenarien. Dieser Code legt fest, **was** das Modell tun darf, **wann** ein Ergebnis als fertig gilt und **wie viel** Kontext es sieht. Er bestimmt auch, **wie** die Ausgabe gegen Compiler, Hardware und eingefrorene Abnahmekriterien geprüft wird.

<p align="center">
  <img src="docs/images/agent-task-en.png" width="860" alt="ZCraft erledigt eine echte Aufgabe: LED-Blinken auf STM32F103, gebaut mit der integrierten GCC-Toolchain">
  <br><sub>Ein echter Lauf gegen DeepSeek: Der Agent hat die Firmware geschrieben und gebaut. Da kein Flashen verlangt war, meldet er offen, dass das Verhalten auf der Platine <i>nicht verifiziert</i> ist.</sub>
</p>

<p align="center">
  <img src="docs/images/home-zh.png" width="420" alt="Chinesische Oberfläche"> <img src="docs/images/settings-de.png" width="420" alt="Deutsche Oberfläche: KI-Schnittstelle">
</p>

## Kernfunktionen

| Bereich | Was ZCraft selbst implementiert |
|---|---|
| **Agenten-Orchestrierung** | Einstufung nach Aufgabenkomplexität (einfache Fragen überspringen die volle Pipeline), Schritt- und Denkbudgets, Modus-Routing (Beratung / Entwicklung / Debugging). Pläne werden in Schritte zerlegt, mit **Abhängigkeitsgraph und Nachweis-Gates**. Dazu kommen persistente Aufgabenprotokolle, ein unbeaufsichtigter Modus und ein Loop-Guard, der bei Stillstand eskaliert, statt sich zu wiederholen. |
| **Mehrere Agentenrollen** | Ein Haupt-Entwicklungsagent und ein **schreibgeschützter Recherche-Sub-Agent**: Er sucht nur und liefert Ergebnisse mit Quellen. Anforderungsanalyse, Architekturentwurf und Abnahme laufen in **isolierten Sitzungen**. Der Prüfer sieht nur die ursprüngliche Anforderung und schreibt Abnahmekriterien, die eingefroren werden, bevor er den Code sieht. Danach prüft er den fertigen Code Punkt für Punkt und führt ein Reverse-Review durch. |
| **Kontextverwaltung** | Ein einheitlicher Projektkontext umfasst Hardwareprofil, Entscheidungen und Gedächtnis. **Kontextbearbeitung auf Transportebene** entfernt veraltete Tool-Ergebnisse, bevor sie das Modell erreichen. Nach der automatischen Komprimierung werden Turn-Status und Originalanfrage erneut eingespielt. Die sichtbare Kontextnutzung steuert manuelles oder automatisches Zurücksetzen. Planschritte laufen in frischen Sitzungen mit expliziter Übergabe. |
| **Tool-Integration** | Ein In-Process-MCP-Server stellt **über 80 Embedded-Tools** bereit:<br>· Build: Keil, GCC, SDCC, Arduino<br>· Flashen: pyOCD, OpenOCD, stcgal<br>· Seriell & Debugging: serieller Monitor mit automatischen Prüfungen, GDB-Debugging, SEGGER RTT<br>· Logikanalysator: Aufzeichnung und Protokolldekodierung (UART / I²C / SPI / CAN)<br>· Analyse: Map-Dateien, Register-Snapshots<br>· Rechner: Timer, Baudrate, Takt, ADC<br>· Recherche: Datenblattsuche |
| **Automatisierte Verifikation** | Die Selbstprüfung vor der Übergabe läuft vollständig im Code: Lint, SDK-Semantik, Scope-Prüfung („nur ändern, was verlangt war“), Erkennung tautologischer Tests und Abdeckung der Anforderungen. Dazu gilt die Regel **„keine Behauptung ohne Nachweis“**. Außerdem gibt es ein Nachweis-Center, eingefrorene Tests, die der Agent nicht ändern kann, Host-Unit-Tests, clang-tidy / Cppcheck und eine Hardware-Schleife: Bauen → Flashen → serielle Prüfung. |
| **Embedded-Wissen als Code** | Ein STM32F1-**Ressourcen-Solver** deckt Taktbaum, Pin-Remap und DMA-Tabellen nach RM0008 ab. Codegeneratoren gibt es für HAL, SPL, CAN, Bootloader und C51. Hinzu kommen eine Chip-/Modul-Wissensbasis, eine Bibliothek mit 18 Treibern, ein SDK-Symbolindex (STM32 HAL, Zephyr, ESP-IDF, FreeRTOS) sowie Konsistenzprüfungen für Verdrahtung und Schaltplan. |
| **Abstraktion des Modellanbieters** | Unterstützt wird jeder Anthropic-Messages-kompatible Endpunkt, mit Voreinstellungen. Ein **lokales Relay** hält den echten Schlüssel im Hauptprozess. Der Agent sieht nur eine zufällige localhost-Adresse und ein Token pro Lauf. Auch die Bilderkennung läuft über das konfigurierte Modell. |
| **Sicherheit & Berechtigungen** | Berechtigungskarten gibt es je Aktionskategorie: Datei bearbeiten, Shell, Build, Flashen, seriell senden. Flashen wird nie dauerhaft erlaubt. Dazu kommen Hardware-Sperren und Pfad-Isolation: Der Agent kann weder ZCraft-Daten noch das Installationsverzeichnis lesen. Checkpoints lassen sich mit einem Klick rückgängig machen, und Exporte werden geschwärzt. |
| **Internationalisierung** | Die Oberfläche gibt es auf Chinesisch, Englisch und Deutsch. Beim Build werden alle UI-Texte per AST extrahiert, zur Laufzeit wird das DOM anhand des Katalogs übersetzt. Inhalte von Nutzer und Modell werden nie übersetzt. Die Modellantworten folgen der UI-Sprache. |

## Architektur

```mermaid
flowchart TB
  subgraph UI["Renderer · eigener Code"]
    chat["Chat & Aufgaben-Zeitleiste"]
    panels["Arbeitsbereiche<br/>Dateien · Seriell · Logikanalysator · Debug · Dokumente"]
    i18n["Laufzeit-i18n<br/>zh-CN · en · de"]
  end

  subgraph MAIN["Hauptprozess · eigener Code"]
    engine["Agenten-Engine<br/>Einstufung · Budgets · Modi · Schrittgraph"]
    roles["Isolierte Rollen<br/>Anforderungen · Architektur · Abnahme"]
    ctx["Kontextverwaltung<br/>Projektkontext · Übergabe nach Komprimierung"]
    verify["Verifikation<br/>Selbstprüfung · Nachweise · eingefrorene Tests · Loop-Guard"]
    tools["MCP-Tool-Server<br/>80+ Embedded-Tools"]
    domain["Embedded-Domäne<br/>Ressourcen-Solver · Codegenerierung · Wissensbasis · Treiber · SDK-Index"]
    perm["Berechtigungen & Isolation<br/>Karten · Hardware-Sperren · Checkpoints"]
    relay["Lokales Relay<br/>Schlüssel-Isolation · Kontextbearbeitung"]
    cfg["Anbieter-Konfiguration<br/>Voreinstellungen · verschlüsselter Schlüssel"]
  end

  subgraph SDK["Zugrunde liegendes SDK · Drittanbieter"]
    agentsdk["Claude Agent SDK<br/>Agentenschleife · eingebaute Datei-/Shell-Tools · Sub-Agenten · Hooks · MCP"]
  end

  subgraph EXT["Drittanbieter-Komponenten (als eigene Programme aufgerufen oder als Bibliotheken gebündelt)"]
    tc["Toolchains<br/>arm-none-eabi-gcc · SDCC · arduino-cli · Keil MDK (vom Nutzer installiert)"]
    hw["Hardware-Tools<br/>pyOCD · OpenOCD · GDB · stcgal · sigrok-cli"]
    sa["Statische Analyse<br/>clang-tidy · Cppcheck"]
    libs["Bibliotheken<br/>STM32 HAL · CMSIS · pdf.js · 7-Zip · Electron"]
  end

  LLM[("Ihr Modell-Endpunkt<br/>Anthropic-Messages-kompatibel")]

  UI <-->|"IPC, Whitelist"| MAIN
  engine --> agentsdk
  agentsdk -->|"Hooks, Berechtigungs-Callback"| engine
  agentsdk --> tools
  tools --> domain
  tools --> tc & hw & sa
  domain --> libs
  agentsdk -->|HTTP| relay --> LLM
  roles --> agentsdk
  cfg --> relay

  classDef own fill:#dbeafe,stroke:#2563eb,color:#0f172a;
  classDef sdk fill:#e5e7eb,stroke:#6b7280,color:#111827;
  classDef ext fill:#ffedd5,stroke:#ea580c,color:#111827;
  class chat,panels,i18n,engine,roles,ctx,verify,tools,domain,perm,relay,cfg own;
  class agentsdk sdk;
  class tc,hw,sa,libs ext;
```

**Blau:** in diesem Repository entwickelt. **Grau:** das zugrunde liegende Agenten-SDK. **Orange:** Tools und Bibliotheken von Drittanbietern. Modulübersicht und Ablauf einer Anfrage: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Herkunft der Bestandteile

| Schicht | Bereitgestellt von | Hinweise |
|---|---|---|
| Agentenschleife, eingebaute Read/Edit/Bash-Tools, Sub-Agenten-Laufzeit, Hook-API | [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) (Anthropic) | Wird über npm installiert, ist **nicht** Teil dieses Repositorys und unterliegt den Bedingungen von Anthropic. |
| Alles unter *Kernfunktionen* | **Dieses Repository** | Apache-2.0 |
| Compiler, Flasher, Debugger, Analysetools | GNU Arm (xPack), SDCC, arduino-cli, pyOCD, OpenOCD, GDB, stcgal, sigrok, clang-tidy, Cppcheck, Keil MDK | Als eigene Programme aufgerufen; bei Bedarf von den offiziellen Release-Seiten geladen oder lokal erkannt. |
| UI-Bibliotheken | Electron, marked, DOMPurify, highlight.js, KaTeX, pdf.js, jsdiff | Siehe [NOTICE](NOTICE). |

## Schnellstart

**Voraussetzungen:** Node.js 20+ und Git. Hauptziel ist Windows 10/11 x64, Linux eignet sich für die Entwicklung. Platine und Debug-Probe sind optional: Alles bis zum Flashen funktioniert ohne Hardware.

```bash
git clone https://github.com/liqiheng777/zcraft-embedded-agent.git
cd zcraft-embedded-agent/app
npm ci
npm start
```

Öffnen Sie beim ersten Start **Einstellungen → KI-Schnittstelle** und gehen Sie so vor:

1. Wählen Sie eine Voreinstellung (DeepSeek, Kimi, GLM, Anthropic) oder *Benutzerdefiniert*.
2. Geben Sie Basis-URL, Modellname und API-Schlüssel ein. Der Schlüssel wird mit dem Schlüsselbund des Betriebssystems verschlüsselt (Electron `safeStorage`) und verlässt Ihren Rechner nur in Anfragen an den konfigurierten Endpunkt.
3. Klicken Sie auf **Speichern und Verbindung testen**.

**Windows-Installer bauen:** `npm run dist:win` (im Ordner `app/`).

### Chip-Pakete

STM32F1 ist eingebaut. Weitere Familien werden als **Chip-Pakete** installiert: STM32F0/F4/G0, GD32, 8051, Arduino AVR, ESP32, die offizielle Beispielbibliothek und die Debug-Tools. ZCraft hostet diese Pakete nicht. Sie haben zwei Möglichkeiten:

- Erzeugen Sie sie selbst aus den offiziellen Herstellerquellen mit `node scripts/build-packs.js` und tragen Sie den Ausgabeordner unter **Einstellungen → Entwicklungsumgebung → Quelle des Supportpakets** ein.
- Oder tragen Sie dort eine beliebige HTTP(S)-Adresse ein, unter der Sie die erzeugten `.7z`-Dateien bereitstellen.

Jedes Paket wird vor der Installation per SHA-256 geprüft. Details: [docs/CHIP_PACKS.md](docs/CHIP_PACKS.md).

## Tests

```bash
bash scripts/run-tests.sh          # Unit-Tests + alle Electron-End-to-End-Szenarien
node --test --test-concurrency=1 test/*.test.js   # nur Unit-Tests
```

Die End-to-End-Tests steuern die echte Electron-App unter Xvfb gegen ein **deterministisches Mock-LLM** (`test/mock-llm.js`). Weder Netzwerk noch API-Schlüssel sind nötig. Hardware-Szenarien führen kompilierte Firmware auf einem **virtuellen QEMU-Board** aus, das mit einer virtuellen seriellen Schnittstelle verbunden ist. Siehe [docs/TESTING.md](docs/TESTING.md).

## Verzeichnisstruktur

```
app/                Electron-Anwendung (package.json, Build-Konfiguration)
  src/main/         Hauptprozess: Agenten-Engine, Tools, Verifikation, Domänenmodule
  src/renderer/     Oberfläche (reines JS + CSS, kein Framework), i18n-Kataloge
  src/preload/      IPC-Whitelist
  src/kb/           Chip- und Modul-Wissensbasis
  src/drivers/      Treiberbibliothek (Sensoren / Displays / Motoren)
  src/packs/        eingebautes STM32F1-Paket, C51-Header
  src/sdkindex/     komprimierte SDK-Symbolindizes
  src/templates/    Projektvorlagen
scripts/            Build, Paketerzeugung, i18n-Extraktion & -Übersetzung, Testlauf
test/               Unit-Tests, E2E-Szenarien, Mock-LLM, virtuelles Board, Testdaten
installer/          NSIS-Installer-Skript
brand/              Icons
docs/               Architektur, Chip-Pakete, i18n, Tests
```

## Internationalisierung

Die Sprache stellen Sie unter **Einstellungen → Darstellung und Eingabe → 语言 / Language / Sprache** um (Automatisch / 简体中文 / English / Deutsch). Ausgangssprache ist Chinesisch. Die englischen und deutschen Kataloge erzeugen `scripts/i18n-extract.js` und `scripts/i18n-translate.js`. Korrekturen können Sie von Hand in `app/src/renderer/i18n/*.json` vornehmen. Siehe [docs/I18N.md](docs/I18N.md).

## Datenschutz

- Kein ZCraft-Server, kein Konto, keine Telemetrie, keine automatischen Updates.
- Chats, Projekte und Einstellungen bleiben im lokalen Benutzerdatenordner. Backups enthalten den API-Schlüssel nicht.
- Netzwerkzugriffe gehen nur an den konfigurierten Modell-Endpunkt und die konfigurierte Paketquelle. Hinzu kommen die offiziellen Release-Seiten der Toolchains, wenn Sie ein Tool installieren.

## Stand & Einschränkungen

- Die Oberfläche ist zuerst für Chinesisch gestaltet. Die englische und die deutsche Übersetzung sind maschinell erstellt und nur stichprobenartig geprüft. Korrekturen sind willkommen.
- Unterstützt werden nur Anthropic-Messages-kompatible Endpunkte, nicht das Format von OpenAI Chat Completions.
- Am tiefsten ist die Unterstützung für STM32F1. Andere Familien hängen von Paketen ab und haben weniger Generatoren.
- Ein Modell kann sich weiterhin irren. Die Verifikationsschichten senken dieses Risiko, beweisen aber keine Korrektheit.

## Mitwirken

Issues und Pull Requests sind willkommen, siehe [CONTRIBUTING.md](CONTRIBUTING.md).

## Lizenz

ZCraft steht unter der [Apache License 2.0](LICENSE). Komponenten von Drittanbietern behalten ihre eigenen Lizenzen (siehe [NOTICE](NOTICE)). Das Claude Agent SDK ist eine separate Abhängigkeit unter den Bedingungen von Anthropic und fällt nicht unter diese Lizenz.
