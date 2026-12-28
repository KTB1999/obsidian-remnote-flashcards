import { tr, LanguageSetting } from "./i18n";
import { App, PluginSettingTab, Setting, Notice, Modal, ButtonComponent } from "obsidian";
import type RemNoteFlashcardsPlugin from "./main";
import { aiGenerateAnswer } from "./ai";
import { ExamGroup } from "./types";
import { checkForUpdate, downloadAndInstall, reloadPlugin } from "./updater";

// ---- Mini-modal to edit one exam group ----
class ExamGroupModal extends Modal {
  private group: ExamGroup;
  private onSave: (g: ExamGroup) => void;

  constructor(app: App, group: ExamGroup, onSave: (g: ExamGroup) => void) {
    super(app);
    this.group = { ...group, paths: [...group.paths] };
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("remnote-group-modal");
    contentEl.createEl("h3", { text: tr("Edit exam group", "Prüfungsgruppe bearbeiten") });

    new Setting(contentEl)
      .setName("Name")
      .setDesc(tr("z.B. 'Fruit Growing exam'", "z.B. 'Obstbau Klausur'"))
      .addText((t) =>
        t.setValue(this.group.name).onChange((v) => (this.group.name = v))
      );

    new Setting(contentEl)
      .setName(tr("Exam date", "Prüfungsdatum"))
      .setDesc("Format: YYYY-MM-DD")
      .addText((t) =>
        t
          .setPlaceholder("2026-07-15")
          .setValue(this.group.examDate)
          .onChange((v) => (this.group.examDate = v))
      );

    new Setting(contentEl)
      .setName(tr("Linked paths", "Verknüpfte Pfade"))
      .setDesc(
        tr("One note or folder per line.\n", "Eine Notiz oder ein Ordner pro Zeile.\n") +
        tr("Folder: 'Sources/Lecture Notes/Agriculture/'\n", "Ordner: 'Sources/VL Notizen/Agrarwissenschaften/'\n") +
        tr("Note: 'Sources/Lecture Notes/Agriculture/Fruit Growing.md'", "Notiz: 'Sources/VL Notizen/Agrarwissenschaften/Obstbau SS2026.md'")
      )
      .addTextArea((ta) => {
        ta.setValue(this.group.paths.join("\n"));
        ta.inputEl.rows = 5;
        ta.inputEl.style.width = "100%";
        ta.onChange((v) => {
          this.group.paths = v
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean);
        });
      });

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText(tr("Save", "Speichern"))
        .setCta()
        .onClick(() => {
          if (!this.group.name) {
            new Notice(tr("Please enter a name.", "Bitte einen Namen eingeben."));
            return;
          }
          this.onSave(this.group);
          this.close();
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ---- Main settings tab ----
export class RemNoteSettingsTab extends PluginSettingTab {
  plugin: RemNoteFlashcardsPlugin;

  constructor(app: App, plugin: RemNoteFlashcardsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: tr("RemNote Flashcards — Settings", "RemNote Flashcards — Einstellungen") });

    // ===== LANGUAGE =====
    new Setting(containerEl)
      .setName("Language / Sprache")
      .setDesc(tr(
        "Automatic follows Obsidian's display language. The plugin reloads after a change.",
        "Automatisch folgt der Anzeigesprache von Obsidian. Nach einer Änderung lädt das Plugin neu."
      ))
      .addDropdown((dd) =>
        dd
          .addOption("auto", tr("Automatic", "Automatisch"))
          .addOption("en", "English")
          .addOption("de", "Deutsch")
          .setValue(this.plugin.pluginData.settings.language)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.language = value as LanguageSetting;
            await this.plugin.savePluginData();
            await reloadPlugin(this.plugin);
          })
      );

    // ===== UPDATE =====
    containerEl.createEl("h3", { text: "Plugin-Update" });

    const currentVersion = this.plugin.manifest.version;
    const updateSetting  = new Setting(containerEl)
      .setName(tr(`Current version: v${currentVersion}`, `Aktuelle Version: v${currentVersion}`))
      .setDesc(tr("Checks GitHub for new releases and installs them directly.", "Prüft GitHub auf neue Releases und installiert sie direkt."));

    let checkBtn: ButtonComponent;
    updateSetting.addButton((btn) => {
      checkBtn = btn;
      btn.setButtonText(tr("Check for updates", "Auf Updates prüfen")).onClick(async () => {
        btn.setButtonText(tr("Checking…", "Prüfe…")).setDisabled(true);
        try {
          const result = await checkForUpdate(currentVersion);
          if (!result.hasUpdate) {
            btn.setButtonText(tr(`✓ Up to date (v${currentVersion})`, `✓ Aktuell (v${currentVersion})`)).setDisabled(false);
            new Notice(tr("No update available — you have the latest version.", "Kein Update verfügbar — du hast die neueste Version."), 4000);
            return;
          }
          // New version found — swap button to install
          btn.setButtonText(tr(`⬇ v${result.latestVersion} install`, `⬇ v${result.latestVersion} installieren`)).setDisabled(false);
          btn.setCta();
          updateSetting.setDesc(
            tr(`New version v${result.latestVersion} available! `, `Neue Version v${result.latestVersion} verfügbar! `) +
            tr(`Click the button to install — Obsidian then reloads the plugin.`, `Klick auf den Button um zu installieren — Obsidian lädt das Plugin danach neu.`)
          );
          btn.onClick(async () => {
            btn.setButtonText(tr("Installing…", "Installiere…")).setDisabled(true);
            try {
              await downloadAndInstall(this.plugin, result.assets);
              new Notice(tr(`✓ v${result.latestVersion} installed — reloading plugin…`, `✓ v${result.latestVersion} installiert — Plugin wird neu geladen…`), 3000);
              setTimeout(() => reloadPlugin(this.plugin), 1000);
            } catch (e: any) {
              new Notice(tr("✗ Update failed: ", "✗ Update fehlgeschlagen: ") + e.message, 8000);
              btn.setButtonText(tr(`⬇ v${result.latestVersion} install`, `⬇ v${result.latestVersion} installieren`)).setDisabled(false);
            }
          });
        } catch (e: any) {
          new Notice(tr("✗ Connection error: ", "✗ Verbindungsfehler: ") + e.message, 8000);
          btn.setButtonText(tr("Check for updates", "Auf Updates prüfen")).setDisabled(false);
        }
      });
    });

    // ===== PRÜFUNGSPLANUNG =====
    containerEl.createEl("h3", { text: tr("Exams", "Prüfungen") });

    const groups = this.plugin.pluginData.settings.examGroups;

    // Render existing groups
    const groupsContainer = containerEl.createDiv("remnote-settings-groups");
    this.renderGroupList(groupsContainer);

    new Setting(containerEl)
      .setName(tr("Add new exam", "Neue Prüfung hinzufügen"))
      .setDesc(tr("Create an exam group and link it to notes or folders.", "Erstelle eine Prüfungsgruppe und verknüpfe sie mit Notizen oder Ordnern."))
      .addButton((btn) =>
        btn.setButtonText(tr("+ Add", "+ Hinzufügen")).onClick(() => {
          const newGroup: ExamGroup = {
            id: Date.now().toString(),
            name: "",
            examDate: "",
            paths: [],
          };
          new ExamGroupModal(this.app, newGroup, async (saved) => {
            this.plugin.pluginData.settings.examGroups.push(saved);
            await this.plugin.savePluginData();
            this.display(); // re-render settings
          }).open();
        })
      );

    new Setting(containerEl)
      .setName(tr("New cards per day (fallback)", "Neue Karten pro Tag (Fallback)"))
      .setDesc(tr("Used when a card has no exam date.", "Wird verwendet, wenn kein Prüfungsdatum für eine Karte gesetzt ist."))
      .addSlider((slider) =>
        slider
          .setLimits(5, 100, 5)
          .setValue(this.plugin.pluginData.settings.newCardsPerDay)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.pluginData.settings.newCardsPerDay = value;
            await this.plugin.savePluginData();
          })
      );

    new Setting(containerEl)
      .setName(tr("Daily reminder", "Tägliche Erinnerung"))
      .setDesc(tr("Shows a notification on startup when cards are due.", "Zeigt beim Start eine Benachrichtigung, wenn Karten fällig sind."))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.pluginData.settings.dailyReminderEnabled)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.dailyReminderEnabled = value;
            await this.plugin.savePluginData();
          })
      );

    // ===== SCAN-ORDNER =====
    containerEl.createEl("h3", { text: tr("Scan folders", "Scan-Ordner") });

    new Setting(containerEl)
      .setName(tr("Flashcard folders", "Ordner für Karteikarten"))
      .setDesc(
        tr("Only these folders are scanned for :: and ::: cards. ", "Nur diese Ordner werden nach :: und ::: Karten abgesucht. ") +
        tr("One folder per line. Leave empty = whole vault.\n", "Ein Ordner pro Zeile. Leer lassen = ganzer Vault.\n") +
        tr("Example: Sources", "Beispiel: Sources")
      )
      .addTextArea((ta) => {
        ta.setPlaceholder(tr("Sources\nSources/Lecture Notes", "Sources\nSources/VL Notizen"));
        ta.setValue(this.plugin.pluginData.settings.scanFolders.join("\n"));
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.onChange(async (value) => {
          this.plugin.pluginData.settings.scanFolders = value
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean);
          await this.plugin.savePluginData();
          await this.plugin.scanVault();
          this.plugin.updateBadge();
        });
      });

    // ===== PDF PANEL =====
    containerEl.createEl("h3", { text: "PDF Panel" });

    new Setting(containerEl)
      .setName(tr("Target folder for imported PDFs", "Zielordner für importierte PDFs"))
      .setDesc(
        tr("PDFs imported via drag & drop are saved here in the vault.\n", "PDFs die per Drag & Drop importiert werden, landen hier im Vault.\n") +
        tr("If your vault is synced (OneDrive, iCloud, Obsidian Sync), imported PDFs reach all devices automatically.", "Falls dein Vault synchronisiert wird (OneDrive, iCloud, Obsidian Sync), landen importierte PDFs automatisch auf allen Geräten.")
      )
      .addText((text) =>
        text
          .setPlaceholder("Attachments/PDFs")
          .setValue(this.plugin.pluginData.settings.pdfAttachmentFolder)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.pdfAttachmentFolder = value || "Attachments/PDFs";
            await this.plugin.savePluginData();
          })
      );

    // ===== KARTEN-SYNTAX =====
    containerEl.createEl("h3", { text: tr("Card syntax", "Karten-Syntax") });

    new Setting(containerEl)
      .setName(tr("Basic card separator", "Basic-Karte Trennzeichen"))
      .setDesc(tr("Default: ::  →  Question :: Answer", "Standard: ::  →  Frage :: Antwort"))
      .addText((text) =>
        text
          .setValue(this.plugin.pluginData.settings.cardSyntaxBasic)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.cardSyntaxBasic = value || "::";
            await this.plugin.savePluginData();
          })
      );

    new Setting(containerEl)
      .setName(tr("Dropdown card separator", "Dropdown-Karte Trennzeichen"))
      .setDesc(tr("Default: :::  →  Term ::: Definition", "Standard: :::  →  Begriff ::: Definition"))
      .addText((text) =>
        text
          .setValue(this.plugin.pluginData.settings.cardSyntaxDropdown)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.cardSyntaxDropdown = value || ":::";
            await this.plugin.savePluginData();
          })
      );

    // ===== AI =====
    containerEl.createEl("h3", { text: "AI" });

    new Setting(containerEl)
      .setName(tr("Enable AI", "AI aktivieren"))
      .setDesc(
        tr("Enables two features:\n", "Aktiviert zwei Funktionen:\n") +
        tr("1. Command 'AI: Generate answer' while writing (Ctrl+P)\n", "1. Command 'AI Antwort generieren' beim Schreiben (Strg+P)\n") +
        tr("2. '✦ Explain' button after flipping a card", "2. '✦ Erklären'-Button nach dem Umdrehen einer Karte")
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.pluginData.settings.aiEnabled)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.aiEnabled = value;
            await this.plugin.savePluginData();
          })
      );

    // ── Provider presets ──────────────────────────────────────────────────
    const presets: Record<string, { url: string; model: string; keyHint: string }> = {
      [tr("🖥️ Ollama (local)", "🖥️ Ollama (lokal)")]: {
        url:     "http://localhost:11434/v1",
        model:   "llama3.2",
        keyHint: "ollama",
      },
      "⚡ NVIDIA NIM": {
        url:     "https://integrate.api.nvidia.com/v1",
        model:   "meta/llama-3.1-8b-instruct",
        keyHint: tr("nvapi-… (free at build.nvidia.com)", "nvapi-… (kostenlos auf build.nvidia.com)"),
      },
      "☁️ OpenAI": {
        url:     "https://api.openai.com/v1",
        model:   "gpt-4o-mini",
        keyHint: "sk-… (platform.openai.com)",
      },
      "🔀 OpenRouter": {
        url:     "https://openrouter.ai/api/v1",
        model:   "meta-llama/llama-3.1-8b-instruct:free",
        keyHint: tr("sk-or-… (openrouter.ai — has free models)", "sk-or-… (openrouter.ai — hat kostenlose Modelle)"),
      },
    };

    let urlInputRef:   HTMLInputElement | null = null;
    let modelInputRef: HTMLInputElement | null = null;
    let keyHintEl:     HTMLElement | null      = null;
    // (keyInputRef intentionally omitted — presets never fill the API key field)

    const presetSetting = new Setting(containerEl)
      .setName("Provider Preset")
      .setDesc(tr("Quick select — fills in URL and model. Enter the API key separately.", "Schnellauswahl — füllt URL und Modell aus. API Key separat eintragen."));

    for (const [label, preset] of Object.entries(presets)) {
      presetSetting.addButton((btn) =>
        btn.setButtonText(label).onClick(async () => {
          this.plugin.pluginData.settings.aiBaseUrl = preset.url;
          this.plugin.pluginData.settings.aiModel   = preset.model;
          await this.plugin.savePluginData();
          if (urlInputRef)   urlInputRef.value   = preset.url;
          if (modelInputRef) modelInputRef.value = preset.model;
          if (keyHintEl)     keyHintEl.textContent = tr(`Key format: ${preset.keyHint}`, `Key-Format: ${preset.keyHint}`);
          new Notice(tr(`✓ ${label} loaded`, `✓ ${label} geladen`), 2000);
        })
      );
    }

    // ── Manual fields ─────────────────────────────────────────────────────
    new Setting(containerEl)
      .setName("Base URL")
      .setDesc(tr("OpenAI-compatible API endpoint.", "OpenAI-kompatibler API-Endpunkt."))
      .addText((text) => {
        urlInputRef = text.inputEl;
        text
          .setValue(this.plugin.pluginData.settings.aiBaseUrl)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.aiBaseUrl = value;
            await this.plugin.savePluginData();
          });
      });

    const keySetting = new Setting(containerEl)
      .setName("API Key")
      .setDesc(tr("For Ollama: 'ollama'. For cloud providers: your personal key.", "Für Ollama: 'ollama'. Für Cloud-Provider: dein persönlicher Key."));
    keyHintEl = keySetting.descEl.createEl("span", { cls: "remnote-key-hint" });
    keySetting.addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder(tr("Enter API key…", "API Key eingeben…"))
        .setValue(this.plugin.pluginData.settings.aiApiKey)
        .onChange(async (value) => {
          this.plugin.pluginData.settings.aiApiKey = value;
          await this.plugin.savePluginData();
        });
    });

    new Setting(containerEl)
      .setName(tr("Model", "Modell"))
      .setDesc(tr("Model name exactly as the provider expects it.", "Modellname exakt wie vom Provider erwartet."))
      .addText((text) => {
        modelInputRef = text.inputEl;
        text
          .setValue(this.plugin.pluginData.settings.aiModel)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.aiModel = value;
            await this.plugin.savePluginData();
          });
      });

    new Setting(containerEl)
      .setName(tr("Test connection", "Verbindung testen"))
      .setDesc(tr("Sends a short test question — confirms that key, URL and model are correct.", "Sendet eine kurze Testfrage — bestätigt dass Key, URL und Modell korrekt sind."))
      .addButton((btn) =>
        btn.setButtonText("Test").setCta().onClick(async () => {
          const tmpSettings = { ...this.plugin.pluginData.settings, aiEnabled: true };
          try {
            const result = await aiGenerateAnswer(
              "What is photosynthesis? Answer in one sentence.",
              "",
              tmpSettings
            );
            new Notice("✓ AI OK: " + result.slice(0, 120), 6000);
          } catch (e: any) {
            new Notice(tr("✗ AI error: ", "✗ AI Fehler: ") + e.message, 8000);
          }
        })
      );
  }

  private renderGroupList(container: HTMLElement) {
    container.empty();
    const groups = this.plugin.pluginData.settings.examGroups;

    if (groups.length === 0) {
      container.createEl("p", {
        text: tr("No exams created yet.", "Noch keine Prüfungen angelegt."),
        cls: "remnote-settings-empty",
      });
      return;
    }

    for (const group of groups) {
      const row = container.createDiv("remnote-settings-group-row");

      const info = row.createDiv("remnote-settings-group-info");
      info.createEl("span", { text: group.name, cls: "remnote-settings-group-name" });
      info.createEl("span", {
        text: group.examDate ? `  📅 ${group.examDate}` : tr("  (no date)", "  (kein Datum)"),
        cls: "remnote-settings-group-date",
      });
      info.createEl("span", {
        text: tr(`  ${group.paths.length} path(s)`, `  ${group.paths.length} Pfad(e)`),
        cls: "remnote-settings-group-paths",
      });

      const actions = row.createDiv("remnote-settings-group-actions");

      // Edit button
      const editBtn = actions.createEl("button", { text: tr("Edit", "Bearbeiten"), cls: "remnote-btn-small" });
      editBtn.onclick = () => {
        new ExamGroupModal(this.app, group, async (saved) => {
          const idx = this.plugin.pluginData.settings.examGroups.findIndex((g) => g.id === saved.id);
          if (idx !== -1) {
            this.plugin.pluginData.settings.examGroups[idx] = saved;
          }
          await this.plugin.savePluginData();
          this.display();
        }).open();
      };

      // Delete button
      const delBtn = actions.createEl("button", { text: "×", cls: "remnote-btn-small remnote-btn-delete" });
      delBtn.onclick = async () => {
        this.plugin.pluginData.settings.examGroups =
          this.plugin.pluginData.settings.examGroups.filter((g) => g.id !== group.id);
        await this.plugin.savePluginData();
        this.display();
      };
    }
  }
}
