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
    contentEl.createEl("h3", { text: "Edit exam group" });

    new Setting(contentEl)
      .setName("Name")
      .setDesc("z.B. 'Fruit Growing exam'")
      .addText((t) =>
        t.setValue(this.group.name).onChange((v) => (this.group.name = v))
      );

    new Setting(contentEl)
      .setName("Exam date")
      .setDesc("Format: YYYY-MM-DD")
      .addText((t) =>
        t
          .setPlaceholder("2026-07-15")
          .setValue(this.group.examDate)
          .onChange((v) => (this.group.examDate = v))
      );

    new Setting(contentEl)
      .setName("Linked paths")
      .setDesc(
        "One note or folder per line.\n" +
        "Folder: 'Sources/Lecture Notes/Agriculture/'\n" +
        "Note: 'Sources/Lecture Notes/Agriculture/Fruit Growing.md'"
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
        .setButtonText("Save")
        .setCta()
        .onClick(() => {
          if (!this.group.name) {
            new Notice("Please enter a name.");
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
    containerEl.createEl("h2", { text: "RemNote Flashcards — Settings" });

    // ===== UPDATE =====
    containerEl.createEl("h3", { text: "Plugin-Update" });

    const currentVersion = this.plugin.manifest.version;
    const updateSetting  = new Setting(containerEl)
      .setName(`Current version: v${currentVersion}`)
      .setDesc("Checks GitHub for new releases and installs them directly.");

    let checkBtn: ButtonComponent;
    updateSetting.addButton((btn) => {
      checkBtn = btn;
      btn.setButtonText("Check for updates").onClick(async () => {
        btn.setButtonText("Checking…").setDisabled(true);
        try {
          const result = await checkForUpdate(currentVersion);
          if (!result.hasUpdate) {
            btn.setButtonText(`✓ Up to date (v${currentVersion})`).setDisabled(false);
            new Notice("No update available — you have the latest version.", 4000);
            return;
          }
          // New version found — swap button to install
          btn.setButtonText(`⬇ v${result.latestVersion} install`).setDisabled(false);
          btn.setCta();
          updateSetting.setDesc(
            `New version v${result.latestVersion} available! ` +
            `Click the button to install — Obsidian then reloads the plugin.`
          );
          btn.onClick(async () => {
            btn.setButtonText("Installing…").setDisabled(true);
            try {
              await downloadAndInstall(this.plugin, result.assets);
              new Notice(`✓ v${result.latestVersion} installed — reloading plugin…`, 3000);
              setTimeout(() => reloadPlugin(this.plugin), 1000);
            } catch (e: any) {
              new Notice("✗ Update failed: " + e.message, 8000);
              btn.setButtonText(`⬇ v${result.latestVersion} install`).setDisabled(false);
            }
          });
        } catch (e: any) {
          new Notice("✗ Connection error: " + e.message, 8000);
          btn.setButtonText("Check for updates").setDisabled(false);
        }
      });
    });

    // ===== PRÜFUNGSPLANUNG =====
    containerEl.createEl("h3", { text: "Exams" });

    const groups = this.plugin.pluginData.settings.examGroups;

    // Render existing groups
    const groupsContainer = containerEl.createDiv("remnote-settings-groups");
    this.renderGroupList(groupsContainer);

    new Setting(containerEl)
      .setName("Add new exam")
      .setDesc("Create an exam group and link it to notes or folders.")
      .addButton((btn) =>
        btn.setButtonText("+ Add").onClick(() => {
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
      .setName("New cards per day (fallback)")
      .setDesc("Used when a card has no exam date.")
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
      .setName("Daily reminder")
      .setDesc("Shows a notification on startup when cards are due.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.pluginData.settings.dailyReminderEnabled)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.dailyReminderEnabled = value;
            await this.plugin.savePluginData();
          })
      );

    // ===== SCAN-ORDNER =====
    containerEl.createEl("h3", { text: "Scan folders" });

    new Setting(containerEl)
      .setName("Flashcard folders")
      .setDesc(
        "Only these folders are scanned for :: and ::: cards. " +
        "One folder per line. Leave empty = whole vault.\n" +
        "Example: Sources"
      )
      .addTextArea((ta) => {
        ta.setPlaceholder("Sources\nSources/Lecture Notes");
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
      .setName("Target folder for imported PDFs")
      .setDesc(
        "PDFs imported via drag & drop are saved here in the vault.\n" +
        "If your vault is synced (OneDrive, iCloud, Obsidian Sync), imported PDFs reach all devices automatically."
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
    containerEl.createEl("h3", { text: "Card syntax" });

    new Setting(containerEl)
      .setName("Basic card separator")
      .setDesc("Default: ::  →  Question :: Answer")
      .addText((text) =>
        text
          .setValue(this.plugin.pluginData.settings.cardSyntaxBasic)
          .onChange(async (value) => {
            this.plugin.pluginData.settings.cardSyntaxBasic = value || "::";
            await this.plugin.savePluginData();
          })
      );

    new Setting(containerEl)
      .setName("Dropdown card separator")
      .setDesc("Default: :::  →  Term ::: Definition")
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
      .setName("Enable AI")
      .setDesc(
        "Enables two features:\n" +
        "1. Command 'AI: Generate answer' while writing (Ctrl+P)\n" +
        "2. '✦ Explain' button after flipping a card"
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
      "🖥️ Ollama (local)": {
        url:     "http://localhost:11434/v1",
        model:   "llama3.2",
        keyHint: "ollama",
      },
      "⚡ NVIDIA NIM": {
        url:     "https://integrate.api.nvidia.com/v1",
        model:   "meta/llama-3.1-8b-instruct",
        keyHint: "nvapi-… (free at build.nvidia.com)",
      },
      "☁️ OpenAI": {
        url:     "https://api.openai.com/v1",
        model:   "gpt-4o-mini",
        keyHint: "sk-… (platform.openai.com)",
      },
      "🔀 OpenRouter": {
        url:     "https://openrouter.ai/api/v1",
        model:   "meta-llama/llama-3.1-8b-instruct:free",
        keyHint: "sk-or-… (openrouter.ai — has free models)",
      },
    };

    let urlInputRef:   HTMLInputElement | null = null;
    let modelInputRef: HTMLInputElement | null = null;
    let keyHintEl:     HTMLElement | null      = null;
    // (keyInputRef intentionally omitted — presets never fill the API key field)

    const presetSetting = new Setting(containerEl)
      .setName("Provider Preset")
      .setDesc("Quick select — fills in URL and model. Enter the API key separately.");

    for (const [label, preset] of Object.entries(presets)) {
      presetSetting.addButton((btn) =>
        btn.setButtonText(label).onClick(async () => {
          this.plugin.pluginData.settings.aiBaseUrl = preset.url;
          this.plugin.pluginData.settings.aiModel   = preset.model;
          await this.plugin.savePluginData();
          if (urlInputRef)   urlInputRef.value   = preset.url;
          if (modelInputRef) modelInputRef.value = preset.model;
          if (keyHintEl)     keyHintEl.textContent = `Key format: ${preset.keyHint}`;
          new Notice(`✓ ${label} loaded`, 2000);
        })
      );
    }

    // ── Manual fields ─────────────────────────────────────────────────────
    new Setting(containerEl)
      .setName("Base URL")
      .setDesc("OpenAI-compatible API endpoint.")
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
      .setDesc("For Ollama: 'ollama'. For cloud providers: your personal key.");
    keyHintEl = keySetting.descEl.createEl("span", { cls: "remnote-key-hint" });
    keySetting.addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("Enter API key…")
        .setValue(this.plugin.pluginData.settings.aiApiKey)
        .onChange(async (value) => {
          this.plugin.pluginData.settings.aiApiKey = value;
          await this.plugin.savePluginData();
        });
    });

    new Setting(containerEl)
      .setName("Model")
      .setDesc("Model name exactly as the provider expects it.")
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
      .setName("Test connection")
      .setDesc("Sends a short test question — confirms that key, URL and model are correct.")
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
            new Notice("✗ AI error: " + e.message, 8000);
          }
        })
      );
  }

  private renderGroupList(container: HTMLElement) {
    container.empty();
    const groups = this.plugin.pluginData.settings.examGroups;

    if (groups.length === 0) {
      container.createEl("p", {
        text: "No exams created yet.",
        cls: "remnote-settings-empty",
      });
      return;
    }

    for (const group of groups) {
      const row = container.createDiv("remnote-settings-group-row");

      const info = row.createDiv("remnote-settings-group-info");
      info.createEl("span", { text: group.name, cls: "remnote-settings-group-name" });
      info.createEl("span", {
        text: group.examDate ? `  📅 ${group.examDate}` : "  (no date)",
        cls: "remnote-settings-group-date",
      });
      info.createEl("span", {
        text: `  ${group.paths.length} path(s)`,
        cls: "remnote-settings-group-paths",
      });

      const actions = row.createDiv("remnote-settings-group-actions");

      // Edit button
      const editBtn = actions.createEl("button", { text: "Edit", cls: "remnote-btn-small" });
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
