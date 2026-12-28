import { tr, setLanguage } from "./i18n";
import { Plugin, TFile, Notice, Editor, MarkdownView } from "obsidian";
import { PluginData, DEFAULT_SETTINGS, Flashcard, cardBelongsToGroup } from "./types";
import { parseFlashcards } from "./parser";
import { getStats, buildDailySession, getTotalDueCount } from "./scheduler";
import { ReviewModal } from "./modal";
import { SessionPickerModal } from "./session-picker";
import { BrowseModal } from "./browse-modal";
import { RemNoteSettingsTab } from "./settings";
import { todayStr } from "./sm2";
import { aiGenerateAnswer } from "./ai";
import { PdfPanelView, PDF_PANEL_VIEW_TYPE } from "./pdf-panel";

export default class RemNoteFlashcardsPlugin extends Plugin {
  pluginData: PluginData = {
    settings: { ...DEFAULT_SETTINGS },
    reviews: {},
    lastReminderDate: "",
    pdfLinks: {},
    lastSession: null,
  };

  allCards: Flashcard[] = [];
  private ribbonBadgeEl: HTMLElement | null = null;

  async onload() {
    await this.loadPluginData();
    setLanguage(this.pluginData.settings.language);

    // Register PDF panel view
    this.registerView(PDF_PANEL_VIEW_TYPE, (leaf) => new PdfPanelView(leaf, this));

    // Ribbon icon — flashcards
    const ribbonIcon = this.addRibbonIcon("layers", "RemNote Flashcards", async () => {
      await this.openSessionPicker();
    });
    this.ribbonBadgeEl = ribbonIcon.createSpan("remnote-ribbon-badge");

    // Ribbon icon — PDF panel
    this.addRibbonIcon("file-text", tr("Open PDF panel", "PDF Panel öffnen"), () => this.openPdfPanel());

    // ── Commands ──────────────────────────────────────────────
    this.addCommand({
      id: "open-session-picker",
      name: tr("Start study session", "Lernsitzung starten"),
      callback: () => this.openSessionPicker(),
    });

    this.addCommand({
      id: "review-current-note",
      name: tr("Study active note", "Aktive Notiz lernen"),
      callback: () => this.reviewCurrentNote(),
    });

    this.addCommand({
      id: "show-stats",
      name: tr("Show statistics", "Statistiken anzeigen"),
      callback: () => this.showStats(),
    });

    this.addCommand({
      id: "browse-cards",
      name: tr("Browse flashcards", "Karteikarten durchsuchen"),
      callback: () => this.browseCards(),
    });

    this.addCommand({
      id: "open-pdf-panel",
      name: tr("Open PDF panel", "PDF Panel öffnen"),
      callback: () => this.openPdfPanel(),
    });

    this.addCommand({
      id: "pdf-insert-page-ref",
      name: tr("PDF: Insert page reference into note", "PDF: Seitenreferenz in Notiz einfügen"),
      callback: () => this.pdfInsertRef(),
    });

    // AI autofill: generates answer for "Frage :: " on the current line
    this.addCommand({
      id: "ai-autofill-card",
      name: tr("AI: Generate answer for the card on this line", "AI: Antwort für Karte auf dieser Zeile generieren"),
      editorCallback: async (editor: Editor) => {
        await this.aiAutofillCard(editor);
      },
    });

    this.addSettingTab(new RemNoteSettingsTab(this.app, this));

    // ── Intercept [[file.pdf#page=N]] clicks → open PDF Panel at that page ──
    this.registerMarkdownPostProcessor((el) => {
      el.querySelectorAll<HTMLElement>("a.internal-link").forEach((linkEl) => {
        const href = linkEl.getAttribute("data-href") ?? linkEl.getAttribute("href") ?? "";
        // Only handle links that point to a .pdf file
        if (!href.match(/\.pdf(#|$)/i)) return;

        // Parse filename and page number out of the href
        const hashIdx  = href.lastIndexOf("#");
        const pdfRef   = hashIdx !== -1 ? href.slice(0, hashIdx) : href;
        const fragment = hashIdx !== -1 ? href.slice(hashIdx + 1) : "";
        const pageNum  = parseInt(fragment.replace(/^page=/i, "")) || 1;

        linkEl.addEventListener("click", async (e) => {
          e.preventDefault();
          e.stopPropagation();

          // Find the PDF anywhere in the vault (by full path, name, or basename)
          const pdfFile = this.app.vault.getFiles().find(
            (f) => f.name === pdfRef || f.path === pdfRef || f.basename === pdfRef
          );
          if (!pdfFile) {
            new Notice(tr(`PDF not found: ${pdfRef}`, `PDF nicht gefunden: ${pdfRef}`));
            return;
          }

          // Open panel (no-op if already open)
          await this.openPdfPanel();
          // Brief delay so the panel view finishes mounting on first open
          await new Promise<void>((r) => setTimeout(r, 80));

          const leaves = this.app.workspace.getLeavesOfType(PDF_PANEL_VIEW_TYPE);
          if (leaves.length === 0) return;
          const view = leaves[0].view as PdfPanelView;
          await view.openPdfAtPage(pdfFile.path, pageNum);
        });
      });
    });

    // Scan vault after layout is ready
    this.app.workspace.onLayoutReady(async () => {
      await this.scanVault();
      this.updateBadge();
      this.checkDailyReminder();
    });

    // Re-scan on file changes
    this.registerEvent(
      this.app.vault.on("modify", async (file) => {
        if (file instanceof TFile && file.extension === "md" && this.inScanScope(file.path)) {
          await this.scanFile(file);
          this.updateBadge();
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("create", async (file) => {
        if (file instanceof TFile && file.extension === "md" && this.inScanScope(file.path)) {
          await this.scanFile(file);
          this.updateBadge();
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile && file.extension === "md") this.handleRename(file, oldPath);
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (file instanceof TFile) {
          this.allCards = this.allCards.filter((c) => c.filePath !== file.path);
          this.updateBadge();
        }
      })
    );
  }

  onunload() {
    this.app.workspace.detachLeavesOfType(PDF_PANEL_VIEW_TYPE);
  }

  // ── Data persistence ───────────────────────────────────────
  async loadPluginData() {
    const raw = await this.loadData();
    if (raw) {
      this.pluginData = {
        settings: { ...DEFAULT_SETTINGS, ...raw.settings },
        reviews: raw.reviews ?? {},
        lastReminderDate: raw.lastReminderDate ?? "",
        pdfLinks: raw.pdfLinks ?? {},
        lastSession: raw.lastSession ?? null,
      };
      setLanguage(this.pluginData.settings.language);

      // Migrate old single examDate field
      const s = this.pluginData.settings as any;
      if (s.examDate && this.pluginData.settings.examGroups.length === 0) {
        this.pluginData.settings.examGroups = [{
          id: "migrated",
          name: tr("Exam", "Prüfung"),
          examDate: s.examDate,
          paths: [],
        }];
        delete s.examDate;
        await this.savePluginData();
      }
    }
  }

  async savePluginData() {
    await this.saveData(this.pluginData);
  }

  // ── Vault scanning ─────────────────────────────────────────
  private inScanScope(filePath: string): boolean {
    const folders = this.pluginData.settings.scanFolders;
    if (folders.length === 0) return true;
    return folders.some((f) => {
      const prefix = f.endsWith("/") ? f : f + "/";
      return filePath.startsWith(prefix);
    });
  }

  async scanVault() {
    const files = this.app.vault.getMarkdownFiles().filter((f) => this.inScanScope(f.path));
    const results = await Promise.all(
      files.map(async (file) => {
        const content = await this.app.vault.read(file);
        return parseFlashcards(content, file.path);
      })
    );
    this.allCards = results.flat();
    await this.migrateLegacyReviews(this.allCards);
  }

  private async scanFile(file: TFile, merge = true) {
    const content = await this.app.vault.read(file);
    const cards = parseFlashcards(content, file.path);
    if (merge) {
      this.allCards = this.allCards.filter((c) => c.filePath !== file.path);
      this.allCards.push(...cards);
    } else {
      this.allCards.push(...cards);
    }
    await this.migrateLegacyReviews(cards);
  }

  /** Move reviews stored under the pre-1.7.6 line-based ids to the stable ids. */
  private async migrateLegacyReviews(cards: Flashcard[]) {
    const { reviews } = this.pluginData;
    let moved = false;
    for (const card of cards) {
      const old = reviews[card.legacyId];
      if (!old || card.legacyId === card.id || reviews[card.id]) continue;
      reviews[card.id] = { ...old, cardId: card.id };
      delete reviews[card.legacyId];
      moved = true;
    }
    if (moved) await this.savePluginData();
  }

  /** A renamed or moved note keeps its cards' review history. */
  private async handleRename(file: TFile, oldPath: string) {
    const oldCards = this.allCards.filter((c) => c.filePath === oldPath);
    this.allCards  = this.allCards.filter((c) => c.filePath !== oldPath);
    if (this.inScanScope(file.path)) await this.scanFile(file);

    // Same content, same parse order — pair old and new cards by position
    const newCards = this.allCards.filter((c) => c.filePath === file.path);
    const { reviews } = this.pluginData;
    let moved = false;
    newCards.forEach((card, i) => {
      const old = oldCards[i];
      if (!old || old.front !== card.front || !reviews[old.id] || reviews[card.id]) return;
      reviews[card.id] = { ...reviews[old.id], cardId: card.id };
      delete reviews[old.id];
      moved = true;
    });
    if (moved) await this.savePluginData();
    this.updateBadge();
  }

  // ── Badge ──────────────────────────────────────────────────
  updateBadge() {
    if (!this.ribbonBadgeEl) return;
    const due = getTotalDueCount(this.allCards, this.pluginData);
    if (due > 0) {
      this.ribbonBadgeEl.setText(due > 99 ? "99+" : String(due));
      this.ribbonBadgeEl.style.display = "flex";
    } else {
      this.ribbonBadgeEl.style.display = "none";
    }
  }

  // ── Daily reminder ─────────────────────────────────────────
  private checkDailyReminder() {
    if (!this.pluginData.settings.dailyReminderEnabled) return;
    const today = todayStr();
    if (this.pluginData.lastReminderDate === today) return;

    const due = getTotalDueCount(this.allCards, this.pluginData);
    if (due > 0) {
      // Find the most urgent exam
      const groups = this.pluginData.settings.examGroups;
      let urgentMsg = "";
      if (groups.length > 0) {
        const sorted = groups
          .filter((g) => g.examDate)
          .sort((a, b) => a.examDate.localeCompare(b.examDate));
        if (sorted.length > 0) {
          const next = sorted[0];
          const days = Math.max(0, Math.round(
            (new Date(next.examDate).getTime() - Date.now()) / 86400000
          ));
          urgentMsg = tr(` — ${next.name} in ${days} days`, ` — ${next.name} in ${days} Tagen`);
        }
      }
      new Notice(
        tr(`📚 RemNote Flashcards: ${due} cards due today${urgentMsg}.\nClick the cards icon in the sidebar.`, `📚 RemNote Flashcards: ${due} Karten heute fällig${urgentMsg}.\nKlicke auf das Karten-Icon in der Sidebar.`),
        8000
      );
    }

    this.pluginData.lastReminderDate = today;
    this.savePluginData();
  }

  // ── Session actions ────────────────────────────────────────
  async openSessionPicker() {
    new SessionPickerModal(this.app, this, this.allCards).open();
  }

  async reviewCurrentNote() {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile) {
      new Notice(tr("No active note open.", "Keine aktive Notiz geöffnet."));
      return;
    }
    await this.scanFile(activeFile);
    const cards = this.allCards.filter((c) => c.filePath === activeFile.path);
    if (cards.length === 0) {
      new Notice(tr("No flashcards in this note.\nUse :: or ::: to create some.", "Keine Karteikarten in dieser Notiz.\nVerwende :: oder ::: zum Erstellen."));
      return;
    }
    new ReviewModal(this.app, this, cards, this.pluginData).open();
  }

  async showStats() {
    const stats = getStats(this.allCards, this.pluginData);
    const groups = this.pluginData.settings.examGroups;

    let groupLines = "";
    if (groups.length > 0) {
      for (const g of groups) {
        const { due, total } = getStats(
          this.allCards.filter((c) => cardBelongsToGroup(c, g)),
          this.pluginData
        );
        groupLines += tr(`\n  ${g.name}: ${due} due / ${total} total`, `\n  ${g.name}: ${due} fällig / ${total} gesamt`);
      }
    }

    new Notice(
      `📊 RemNote Flashcards\n\n` +
      tr(`Total: ${stats.total} cards\n`, `Gesamt: ${stats.total} Karten\n`) +
      tr(`✅ Learned: ${stats.learned}\n`, `✅ Gelernt: ${stats.learned}\n`) +
      tr(`🔴 Due: ${stats.due}\n`, `🔴 Fällig: ${stats.due}\n`) +
      tr(`🆕 New: ${stats.unseen}`, `🆕 Neu: ${stats.unseen}`) +
      (groupLines ? tr(`\n\nBy exam:${groupLines}`, `\n\nNach Prüfung:${groupLines}`) : ""),
      12000
    );
  }

  async browseCards() {
    new BrowseModal(this.app, this, this.allCards, this.pluginData).open();
  }

  // ── PDF Panel ──────────────────────────────────────────────
  async openPdfPanel() {
    // Reuse existing panel leaf if already open, otherwise open in right split
    const existing = this.app.workspace.getLeavesOfType(PDF_PANEL_VIEW_TYPE);
    if (existing.length > 0) {
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: PDF_PANEL_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  pdfInsertRef() {
    // Delegate to the open panel view if it exists
    const leaves = this.app.workspace.getLeavesOfType(PDF_PANEL_VIEW_TYPE);
    if (leaves.length === 0) {
      new Notice(tr("The PDF panel is not open. Open it first with 'Open PDF panel'.", "PDF Panel ist nicht geöffnet. Öffne es zuerst mit 'PDF Panel öffnen'."));
      return;
    }
    const view = leaves[0].view as PdfPanelView;
    (view as any).insertPageRef();
  }

  // ── AI Autofill (while writing) ────────────────────────────
  async aiAutofillCard(editor: Editor) {
    if (!this.pluginData.settings.aiEnabled) {
      new Notice(tr("AI is not enabled. Please enable it in Settings → AI.", "AI ist nicht aktiviert. Bitte in Einstellungen → AI aktivieren."));
      return;
    }

    const cursor = editor.getCursor();
    const lineText = editor.getLine(cursor.line);

    // Detect ::: or :: separator, and check if answer is already filled
    let front = "";
    let insertPos = lineText.length;

    // Try ::: first
    const tripleIdx = lineText.indexOf(":::");
    if (tripleIdx !== -1) {
      const after = lineText.slice(tripleIdx + 3).trim();
      if (after !== "") {
        new Notice(tr("This line already has an answer.", "Diese Zeile hat bereits eine Antwort."));
        return;
      }
      front = lineText.slice(0, tripleIdx).trim();
      insertPos = lineText.length;
    } else {
      // Try ::
      const basicIdx = lineText.indexOf("::");
      if (basicIdx !== -1) {
        const after = lineText.slice(basicIdx + 2).trim();
        if (after !== "") {
          new Notice(tr("This line already has an answer.", "Diese Zeile hat bereits eine Antwort."));
          return;
        }
        front = lineText.slice(0, basicIdx).trim();
        insertPos = lineText.length;
      }
    }

    if (!front) {
      new Notice(tr("No :: or ::: found on this line.\nExample: Question :: ", "Kein :: oder ::: auf dieser Zeile gefunden.\nBeispiel: Frage :: "));
      return;
    }

    const notice = new Notice(tr("✦ AI is generating an answer...", "✦ AI generiert Antwort..."), 0);
    try {
      const answer = await aiGenerateAnswer(front, "", this.pluginData.settings);
      notice.hide();
      if (!answer) {
        new Notice(tr("The AI returned no answer.", "AI hat keine Antwort zurückgegeben."));
        return;
      }
      // Insert answer after the separator (with a space)
      editor.replaceRange(
        " " + answer,
        { line: cursor.line, ch: insertPos },
        { line: cursor.line, ch: insertPos }
      );
      new Notice(tr("✓ Answer inserted", "✓ Antwort eingefügt"), 2000);
    } catch (e) {
      notice.hide();
      new Notice(tr("AI error: ", "AI Fehler: ") + e.message);
    }
  }
}
