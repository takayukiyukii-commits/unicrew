/**
 * ここで指定した画面の文だけに名称を当てる。label は見出し全体、phrase は日英それぞれの文の中の語。
 * 同じ字でも「変更」タブと「名前を変更」は別。本文・補足の差し込み値や操作 ID は検索しない。
 * 空文字はその言語の文に対応する語がない場合。元の訳との一致は試験で確かめる。
 */
import type common from "../messages/ja/common.json";
import type chat from "../messages/ja/chat.json";
import type { DisplayNames, NameId, NameLocale } from "./catalog";

type Key = keyof typeof common | keyof typeof chat;
interface Slot {
  id: NameId;
  text?: Record<NameLocale, string>;
}
export const displaySlots = new Map<string, Slot[]>();

function bind(slot: Slot, keys: readonly Key[]) {
  for (const key of keys) {
    const entries = displaySlots.get(key) ?? [];
    entries.push(slot);
    displaySlots.set(key, entries);
  }
}
function label(id: NameId, ...keys: Key[]) {
  bind({ id }, keys);
}
function phrase(id: NameId, ja: string, en: string, ...keys: Key[]) {
  bind({ id, text: { ja, en } }, keys);
}

label("promptCopy", "prompt.copy");
label("promptOpen", "prompt.open");
label("reloadAgent", "reload.action");
label("regenerateTitle", "title.regenerate");
label("repositoryStart", "repo.start");
label("projectActions", "projectAction.title");
label("group", "staff.dept", "company.depts");
phrase("group", "グループ", "department", "staff.noDept", "company.addDept");
phrase("group", "グループ", "departments", "setup.editable");
label("agentSettings", "staff.title", "crew.staffSettings");
label("addAgent", "crew.addStaff", "company.addStaff");
label("assignments", "assign.title", "workflow.task");
phrase("assignments", "AI への依頼", "assignments", "settingsItem.assignmentView");
label("request", "handoff.request");
phrase("request", "依頼", "requests", "staff.lead", "boss.examples");
phrase("request", "依頼文", "Instructions", "attach.prompt");
phrase("request", "依頼", "messages", "assign.expand", "assign.collapse", "conversationView.panel");
label("report", "handoff.report");
phrase("report", "報告", "reports", "deck.collecting");
phrase("report", "報告", "replies", "staff.lead");
label("tools", "assign.tools");
label("you", "boss.you", "message.youDefault");
phrase("you", "あなた", "you", "crew.fromYou");
phrase("conversation", "会話", "conversation", "settings.crashResumeHint", "background.without", "background.hidden", "find.chat", "keys.back", "keys.forward", "keys.worktree",
   "keys.nextAI", "keys.previousAI", "keys.copyReference", "ref.missing", "ref.failed", "ref.open", "pop.open", "pop.read", "automation.target", "automation.none", "settingsNav.scopeChat", "settingsItem.keepWorkspaceVisible", "past.continue",
   "usageSettings.onReturn", "usageSettings.handoffHelp", "keys.busy", "menu.file.new", "palette.thread.new",
   "palette.thread.new.desc", "workflow.wrongTarget", "workflow.pending", "routines.chooseConversation",
   "routines.historyHint", "routines.historyFailed", "routines.dedicated", "routines.background",
   "routines.backgroundUnavailable", "crew.threadOf", "setup.create",
   "project.new", "list.new", "usage.title", "usage.unavailable", "pair.only", "pair.failed", "assign.open",
   "split.id", "navigate.back", "navigate.forward", "navigate.worktree", "short.open", "background.currentBusy",
   "model.keep", "model.kept", "model.save", "model.notSaved", "crew.allChats", "routines.intro", "past.choose");
phrase("conversation", "会話", "chat", "conversationView.pair", "terminalDock.original", "terminalDock.below",
   "terminalDock.tile", "top.leadTurns", "crew.leadSection", "crew.leadSettings", "crew.parentBar",
   "board.organize", "staff.cantDeleteLead", "staff.choose", "review.small", "side.terminal", "split.start",
   "split.active", "command.side", "assign.centerHint");
phrase("conversation", "会話", "Conversation", "settingsNav.conversation");
phrase("conversation", "会話", "conversations", "sidebar.pastConversations", "settingsItem.deviceUsage",
   "settingsItem.handoffHint", "palette.search.label", "palette.placeholder", "list.title");
phrase("conversation", "会話", "Conversation", "timeline.history", "crew.layoutMore", "settingsItem.automation", "routines.destination", "routines.historyConversation",
   "crew.companySettings", "company.title", "company.name", "company.tagline", "setup.step1", "pair.history",
   "transfer.title");
phrase("conversation", "会話", "Conversations", "sidebar.pastConversationsHint", "crew.listTitle", "setup.lead");
phrase("conversation", "会話", "chats", "top.staffTurns", "assign.help");
phrase("conversation", "会話", "", "crew.terminalHint", "pair.show", "fork.action");
phrase("conversation", "会話", "messages", "board.search");
phrase("conversation", "", "conversation", "setup.lead");
phrase("conversation", "", "chats", "crew.movedBody");
phrase("conversation", "", "conversations", "past.choose");
label("chat", "sidebar.office", "office.name");
phrase("chat", "チャット", "Chat", "keys.where.office", "officeDelivery.noOffice",
   "officeDelivery.noWorkspace", "officeDelivery.noLead", "officeDelivery.notReady", "walkthrough.step2Body",
   "walkthrough.step3Title", "walkthrough.step3Body", "walkthrough.openOffice", "freeMode.step.spawn.title",
   "freeMode.step.spawn.desc", "freeMode.allDone", "past.openOffice", "past.continue",
   "routines.promptPlaceholder");
phrase("chat", "チャット", "chat", "reviewSettings.hint", "settings.work.notifyBody", "crew.movedTitle");
phrase("chat", "会話", "chat", "palette.view.chat", "menu.view.chatSwitch");
phrase("chat", "会話", "Chat", "menu.view.chatCurrent");
phrase("chat", "チャット", "", "settingsItem.sendKey");
label("mainChat", "crew.leadSection", "top.leadTurns");
phrase("mainChat", "メインの会話", "Main chat", "crew.leadSettings");
phrase("mainChat", "メインの会話", "main chat", "staff.cantDeleteLead");
phrase("mainChat", "", "main chat", "setup.step4");
phrase("mainChat", "", "main conversation", "side.noNesting");
label("otherChats", "top.staffTurns");
label("sideChat", "side.badge");
phrase("sideChat", "横の相談", "side chat", "settingsItem.sideView");
phrase("sideChat", "相談", "side chat", "conversationView.hint", "conversationView.alone");
phrase("sideChat", "別の相談", "side chat", "command.noSide");
phrase("sideChat", "サイドチャット", "side chat", "side.noNesting");
phrase("sideChat", "別の会話で相談", "separate chat", "command.side");
label("boardSearch", "board.search");
phrase("handled", "対応済み", "Handled", "settingsItem.chatSettleMerged");
phrase("conversation", "会話", "conversations", "settingsItem.chatKeepPulls");
phrase("conversation", "会話", "conversation", "github.track", "github.tracked");
phrase("workspace", "作業場所", "workspace", "pop.changed", "github.trackingChanged");
phrase("changes", "変更", "Changes", "github.trackingChanged", "sort.prHint");
label("organization", "settingsNav.organization");
label("archive", "sort.parked");
label("unread", "sort.unread");
phrase("unread", "未読", "unread", "sort.mark");
label("topic", "sort.name");
phrase("topic", "話題", "topic", "sort.project", "sort.problem", "topic.edit", "topic.members", "topic.new", "topic.remove", "topic.removeHint", "topic.join");
phrase("conversation", "会話", "Conversations", "topic.members", "topic.removeHint", "sort.bodyUnreadable");
phrase("conversation", "会話", "conversations", "topic.find");
phrase("conversation", "会話", "conversation", "topic.join", "topic.empty");
phrase("newChat", "新しい会話", "New conversation", "topic.new");
phrase("topic", "話題", "Topic", "sort.edit", "projectOffer.topic");
phrase("topic", "話題", "topic", "projectOffer.topicFrom");
phrase("conversation", "会話", "conversation", "projectOffer.topic");
label("tags", "sort.tags");
phrase("tags", "タグ", "Tags", "settingsItem.chatHiddenTags", "sort.labels");
phrase("tags", "タグ", "tags", "sort.edit", "sort.tagHint", "sort.problem");
phrase("conversation", "会話", "conversations", "settingsItem.chatGrouping", "settingsItem.chatSort");
phrase("conversation", "会話", "conversation", "sort.section", "sort.unknown", "sort.bodyNone");
label("timeFormat", "settingsItem.timeFormat");
label("modelList", "settingsItem.modelList");
phrase("conversation", "会話", "", "recent.hint");
phrase("workspace", "作業場所", "workspaces", "recent.hint", "recent.error");
phrase("workspace", "作業フォルダ", "work folders", "recent.wait");
phrase("conversation", "会話", "conversation", "recent.loaded");
phrase("project", "プロジェクト", "project", "find.project", "sort.project", "start.local");
phrase("project", "プロジェクト", "projects", "start.shared");
phrase("conversation", "会話", "conversations", "settingsItem.startAgent", "settingsItem.startPermission", "start.unchanged", "start.count");
phrase("conversation", "会話", "conversation", "start.invalid");
phrase("project", "プロジェクト", "Project", "settingsNav.project", "settingsItem.projectOptions", "worktree.shared");
phrase("conversation", "会話", "Conversations", "settingsItem.projectOrganize");
phrase("workspace", "作業場所", "workspace", "settingsItem.projectOrganize", "projectPrefs.missing");
phrase("workspace", "作業フォルダ", "work folder", "projectPrefs.empty");
phrase("diff", "差分", "Diffs", "settingsItem.projectReview");
phrase("diff", "差分", "Diff", "projectPrefs.next");
label("workspace", "sort.folder");
phrase("handled", "対応済み", "Handled", "settingsItem.chatIdleDays");
phrase("later", "あとで", "", "settingsItem.chatReminders", "sort.pending");
phrase("pinned", "ピン留め", "pinned", "sort.attention");
phrase("sidebar", "左の一覧", "sidebar", "settingsItem.chatHideUsage", "settingsItem.chatHidePulls", "settingsItem.chatHideIssues");
phrase("usage", "使用量", "usage", "settingsItem.chatHideUsage");
label("chatList", "crew.listTitle");
label("newChat", "project.new", "menu.file.new", "palette.thread.new");
phrase("newChat", "新しい会話", "new conversation", "palette.thread.new.desc", "keys.busy");
phrase("newChat", "新しい会話", "New conversation", "sidebar.noThreads", "projectOffer.keep");
label("past", "sidebar.pastConversations");
phrase("past", "過去の会話", "Past conversations", "past.choose", "past.loadError");
label("pair", "pair.show");
label("fork", "fork.action");
phrase("handoff", "引き継ぎ文", "handoff", "settingsItem.handoffHint", "short.open", "fork.draft");
phrase("queue", "次に渡す指示", "Queued instructions", "boss.queue");
phrase("draft", "下書き", "Draft", "inbox.draft");
phrase("draft", "下書き", "draft", "fork.keep", "review.add", "command.side");
phrase("draft", "書きかけ", "draft", "boss.stashHint");
phrase("draft", "下書き", "Drafts", "boss.stashTitle", "draft.windowFailed");
label("stash", "boss.stash");
phrase("stash", "脇に置いた", "set aside", "boss.stashTitle");
phrase("instructions", "指示", "instructions", "boss.title", "boss.queue");
phrase("instructions", "指示", "instruction", "crew.toDesk", "walkthrough.step3Label", "walkthrough.step3Title");
label("examples", "boss.examples");
label("tips", "boss.tips");
label("quote", "boss.quote");
label("attachments", "attach.open");
label("question", "boss.question", "workflow.question");
phrase("question", "質問", "question", "boss.placeholder.question", "command.side");
label("record", "rewind.record");
label("turnModel", "limit.thisTurn");
label("composerActions", "command.title");
phrase("project", "プロジェクト", "Projects", "list.title");
phrase("project", "プロジェクト", "project", "list.new", "crew.companySettings", "company.title", "setup.title",
   "setup.lead", "setup.editable", "setup.newProject", "setup.joined", "setup.chatPlaceholder", "projects.taken", "projects.failed", "officeDelivery.noOffice", "officeDelivery.noWorkspace",
   "officeDelivery.noLead", "settingsNav.scopeBoth", "keys.project", "keys.inherited");
phrase("project", "プロジェクト", "Project", "top.edit", "crew.scope", "projects.title", "setup.project", "setup.projectName");
phrase("project", "プロジェクト", "projects", "keys.shared", "crew.allProjects");
phrase("project", "プロジェクト", "", "crew.movedBody");
label("workspace", "workspaceStrip.folder", "setup.step3", "reference.root");
phrase("workspace", "作業場所", "workspace", "crew.folder", "settingsItem.keepWorkspaceVisible", "terminalDock.original",
   "workflow.wrongTarget", "workspaceStrip.open", "review.earlier", "review.kept");
phrase("workspace", "作業フォルダ", "working folder", "terminal.staffHint", "previewPane.place",
   "terminalDock.startError", "reference.failed");
phrase("workspace", "作業フォルダ", "folder", "terminal.staffMissing", "changes.desktop");
phrase("workspace", "作業場所", "working folder", "background.without", "background.unavailable", "split.baseError");
phrase("workspace", "作業場所", "folder", "background.note", "background.changed");
phrase("workspace", "作業フォルダ", "work folder", "officeDelivery.noWorkspace", "walkthrough.step3Body",
   "freeMode.allDone", "crew.movedBody", "boss.noWorkspace", "boss.pickWorkspace", "setup.lead");
phrase("workspace", "ワークスペース", "workspace", "sidebar.explorerLong", "palette.workspace.change",
   "menu.file.openWorkspace", "explorer.pickWorkspaceTitle", "explorer.changeWorkspace", "workspace.notSelected");
phrase("workspace", "作業フォルダ", "folders", "palette.placeholder");
phrase("workspace", "作業フォルダ", "workspace", "review.pick");
phrase("workspace", "作業フォルダ", "Work folder", "company.workspace");
phrase("workspace", "作業場所", "folder", "company.keepFailed");
phrase("workspace", "作業場所", "working folders", "terminalDock.folder");
phrase("workspace", "作業場所", "work folder", "project.moved");
phrase("worktree", "作業用の別フォルダ", "Separate working folders", "settingsNav.worktrees", "split.badDirectory");
phrase("worktree", "別フォルダ", "worktrees", "settingsItem.projectWorktrees", "settingsItem.worktreeParent", "settingsItem.worktreeCleanup");
phrase("worktree", "作業場所", "worktrees", "worktree.about");
phrase("worktree", "別の作業フォルダ", "worktree", "split.title");
phrase("worktree", "作業場所", "worktree", "split.active");
phrase("worktree", "別の作業場所", "worktree", "split.failed");
phrase("worktree", "作業場所", "Worktree", "split.settingsChanged");
phrase("worktree", "作業フォルダ", "worktree", "routines.dedicated");
phrase("worktree", "別フォルダ", "separate folder", "navigate.worktree", "keys.worktree");
phrase("job", "仕事", "job", "staff.thisJob", "top.usage", "settingsItem.jobTokenBudget");
phrase("job", "仕事", "work", "board.search", "staff.manual");
label("jobFlow", "board.title");
label("deliveries", "side.deliveries", "handoff.delivery");
phrase("deliveries", "納品", "deliveries", "crew.sideOpen");
phrase("deliveries", "納品", "files", "side.noDeliveries");
phrase("deliveries", "納品", "delivery", "review.auto");
phrase("deliveries", "納品", "Deliveries", "reviewSettings.autoHint");
label("notices", "side.notices");
phrase("notices", "通知", "notices", "crew.sideOpen", "side.noNotices");
label("inbox", "inbox.title");
phrase("inbox", "相談", "questions", "crew.sideOpen");
label("inquiry", "inbox.customer");
phrase("inquiry", "相談", "inquiries", "inbox.empty");
label("reply", "inbox.draft");
label("runHistory", "routines.history");
label("routines", "settingsNav.routines", "settingsItem.routines", "routines.title", "palette.routines.open");
phrase("routines", "ルーティーン（定期の仕事）", "Routines (scheduled runs)", "menu.file.routines");
phrase("routines", "定期の仕事", "routines", "settings.routinesOpen", "routines.saveFailed");
phrase("routines", "ルーティーン", "routine", "routines.addCta");
phrase("routines", "ルーティーン", "routines", "routines.empty");
phrase("routines", "定期の仕事", "scheduled runs", "routines.historyEmpty");
phrase("routines", "定期の仕事", "scheduled tasks", "routines.checkFailed");
label("schedule", "routines.schedules");
phrase("schedule", "予定", "schedule", "routines.historyFilter", "routines.dedicated", "routines.historyHint");
phrase("schedule", "予定", "Schedules", "routines.intro");
phrase("schedule", "", "schedules", "routines.intro");
label("workflow", "workflow.title");
phrase("workflow", "手順をつなぐ仕事", "workflows", "settingsItem.workflows");
label("pinned", "board.pinned");
label("later", "board.later");
phrase("later", "あとで", "", "board.sleepNote");
label("handled", "board.archived");
phrase("handled", "対応済み", "Handled", "settingsNav.archive", "settingsHint.archive");
phrase("handled", "対応済み", "Handled", "board.auto");
label("idle", "board.idle");
label("working", "board.working");
phrase("working", "作業中", "Working", "crew.working");
label("done", "board.done");
label("explorer", "sidebar.explorer", "explorer.title");
phrase("explorer", "エクスプローラー", "Explorer", "sidebar.expand", "sidebar.explorerTooltip");
phrase("explorer", "エクスプローラー", "explorer", "palette.explorer.close", "palette.explorer.open", "editor.empty",
   "editor.noTabHint");
phrase("editor", "エディタ", "editor", "find.hint", "editor.loading", "explorer.footerLine1", "sidebar.explorerLong");
label("fileOpen", "editor.open");
label("newFile", "explorer.dialog.newFileTitle");
phrase("newFile", "新規ファイル", "New File", "explorer.ctx.newFile");
label("newFolder", "explorer.dialog.newFolderTitle");
phrase("newFolder", "新規フォルダー", "New Folder", "explorer.ctx.newFolder");
label("reload", "explorer.refresh", "addons.reload", "addons.reloadTooltip", "previewPane.refresh",
   "review.again");
label("saveMarkdown", "export.title");
phrase("conversation", "会話", "chat", "export.title");
label("copyCsv", "table.copyCsv");
phrase("copy", "コピー", "Copy", "table.copyCsv");
label("imageMarks", "image.annotate");
label("copyPath", "explorer.ctx.copyPath", "previewPane.path");
label("changes", "changes.title");
phrase("changes", "変更", "changes", "workspaceStrip.open", "reviewSettings.hint", "changes.read",
   "changes.openError", "changes.retry");
phrase("changes", "変更", "Changes", "worktree.about", "crew.sideOpen");
phrase("changes", "", "Changes", "reviewSettings.autoHint");
phrase("changes", "", "changes", "changes.open");
phrase("diff", "差分", "Diff", "settingsItem.reviewLayout", "settingsItem.reviewColors", "editor.diffTab");
phrase("diff", "差分", "Diffs", "settingsNav.diffs");
phrase("diff", "差分", "diff", "editor.diffReadOnly", "editor.diffBinary", "editor.diffTooLarge");
phrase("diff", "差分", "comparison", "changes.openError");
phrase("diff", "差分", "", "changes.open", "commits.noFiles");
label("compare", "review.title");
label("notes", "review.note");
label("preview", "previewPane.title", "review.formatSample");
phrase("preview", "プレビュー", "preview", "settingsItem.previewWidth");
phrase("preview", "プレビュー", "Preview", "settings.work.autoPreviewTitle");
label("sample", "review.sample");
label("code", "review.source");
label("outputs", "notebook.saved");
label("notebook", "notebook.view");
label("terminal", "sidebar.terminal", "terminal.title");
phrase("terminal", "ターミナル", "terminal", "keys.where.outside", "keys.help", "crew.terminal", "side.terminal",
   "term.working", "settings.work.notifyBody", "terminal.staffFull", "terminal.splitTitle", "terminal.splitAria",
   "terminal.closePaneTitle", "terminal.closePaneAria", "terminal.pageTabTitle", "terminal.newPageTitle",
   "terminal.newAiTitle", "terminal.newAiAria", "terminal.findPlaceholder", "terminal.maximizeTitle",
   "terminalDock.max", "terminalDock.startError", "terminalDock.hide", "officeDelivery.pending",
   "officeDelivery.retry", "settings.gemini.authMethod1Post");
phrase("terminal", "ターミナル", "Terminal", "keys.where.terminal", "crew.activitySection", "term.instruction",
   "term.done", "terminal.pageTabOutput", "terminal.pageTabExited", "activity.title");
phrase("terminal", "端末", "terminal", "terminalDock.unsent");
phrase("terminal", "端末", "terminals", "terminalDock.folder");
label("staffTerminal", "crew.terminal");
phrase("sidebar", "サイドバー", "sidebar", "sidebar.expand", "sidebar.expandShort", "chatMenu.closeList", "past.choose");
phrase("sidebar", "左の一覧", "sidebar", "keys.sidebar", "ref.done");
phrase("rightPanel", "右欄", "side panel", "conversationView.panel", "settingsItem.reviewAuto");
phrase("rightPanel", "右欄", "", "reviewSettings.hint");
label("addons", "sidebar.addons");
phrase("addons", "機能の追加", "Add features", "palette.view.addons", "menu.view.addonsCurrent",
   "settings.display.autoCheckBody1", "settings.display.scope");
phrase("addons", "機能の追加", "add features", "menu.view.addonsOpen");
phrase("addon", "アドオン", "Add-on", "settings.display.heading");
phrase("addon", "アドオン", "add-ons", "settingsItem.addonAutoCheck", "settingsItem.addonAutoApply");
phrase("addon", "アドオン", "add-on", "addons.partialLoadError");
phrase("plugins", "プラグイン", "plugins", "sidebar.addonsTooltip", "addons.tab.claudePlugin",
   "addons.tab.codexPlugin", "palette.view.addons", "settings.display.scope");
phrase("skills", "スキル", "skills", "sidebar.addonsTooltip", "addons.tab.claudeSkill", "addons.tab.codexSkill",
   "palette.view.addons", "settings.display.scope");
phrase("conversation", "会話", "Chat", "settingsItem.chatWidth", "settingsItem.chatFont", "settingsItem.chatSize");
phrase("terminal", "ターミナル", "Terminal", "settingsItem.terminalFont", "settingsItem.terminalSize");
label("mathRendering", "settingsItem.mathRendering");
label("renderDiagrams", "settingsItem.renderDiagrams");
label("readerLevel", "settingsItem.readerLevel");
label("voiceAndCapture", "settingsNav.audio");
label("voice", "settingsItem.voiceInput");
label("dictionary", "settingsItem.voiceDictionary");
label("readAloud", "settingsItem.readAloud");
phrase("voice", "音声入力", "Voice input", "voice.mic", "voice.appOnly", "voice.error.missing");
phrase("voice", "音声入力", "Voice typing", "voice.started", "voice.startedDraft");
label("capture", "settingsItem.windowCapture", "attach.capture");
label("mic", "settingsItem.microphone");
phrase("usage", "使用量", "Usage", "settingsNav.usage", "settingsItem.deviceUsage", "usage.title", "price.help");
phrase("usage", "使用量", "usage", "top.tokensHint");
label("activity", "work.viewLabel");
label("palette", "keys.palette", "palette.dialogLabel");
label("fileMenu", "menu.file");
label("editMenu", "menu.edit");
label("viewMenu", "menu.view", "palette.category.view");
label("helpMenu", "menu.help", "palette.category.help");
phrase("openWorkspace", "ワークスペースを開く", "Open workspace", "menu.file.openWorkspace");
phrase("openWorkspace", "ワークスペースを開く", "Open / switch workspace", "palette.workspace.change");
phrase("openWorkspace", "作業フォルダを開く", "Open working folder", "previewPane.place");
label("copy", "menu.edit.copy", "inbox.copy", "message.copy", "terminal.integrationCopy");
label("paste", "menu.edit.paste");
label("selectAll", "menu.edit.selectAll");
label("welcome", "settingsItem.walkthrough");
phrase("welcome", "セットアップ", "setup", "walkthrough.dialogLabel");
phrase("welcome", "はじめの準備", "setup", "palette.walkthrough.replay");
phrase("whatsNew", "What's New", "What's New", "palette.whatsnew.show");
label("version", "menu.help.version");
label("settings", "settings.title", "sidebar.settings", "palette.category.settings");
phrase("settings", "設定", "Settings", "menu.file.settings");
phrase("settings", "設定", "settings", "palette.settings.open", "settingsNav.searchPlaceholder", "company.title",
   "crew.companySettings", "crew.leadSettings", "staff.title", "crew.staffSettings", "top.edit",
   "settingsItem.advancedMode", "officeDelivery.noLead", "keys.shared");
label("general", "settingsNav.general");
label("profile", "settings.profile.heading");
label("appearance", "settingsNav.appearance", "appearance.heading");
phrase("appearance", "見た目", "Appearance", "settingsItem.appearance");
label("responseStreamingMode", "settingsItem.responseStreamingMode");
label("projectRepositories", "settingsItem.projectRepositories");
phrase("projectRepositories", "関連リポジトリ", "Linked repositories", "repos.changed");
phrase("workspace", "作業場所", "", "repos.hint", "repos.linked");
phrase("diff", "差分", "diffs", "repos.hint");
phrase("conversation", "会話", "", "repos.current");
label("projectWriters", "settingsItem.projectWriters");
label("shortWriter", "settingsItem.shortWriter");
label("titleWriter", "settingsItem.titleWriter");
label("threadTitleInstructions", "settingsItem.threadTitleInstructions");
label("changeWriter", "settingsItem.changeWriter");
phrase("conversation", "会話", "conversation", "split.continue", "split.moveProblem", "split.keepNew");
label("commitHistory", "changes.history");
label("draftSubject", "commit.regenerate");
label("suggestBranch", "branch.regenerate");
phrase("worktree", "別フォルダ", "worktree", "branch.choose");
label("branchNamingMode", "settingsItem.branchNamingMode");
label("branchNameInstructions", "settingsItem.branchNameInstructions");
label("gitWritingStyle", "settingsItem.gitWritingStyle");
label("gitWritingInstructions", "settingsItem.gitWritingInstructions");
label("backgroundActivity", "settingsItem.backgroundActivity");
label("backgroundGit", "settingsItem.backgroundGit");
label("ghqCloneLayout", "settingsItem.ghqCloneLayout");
label("fastWorktreeCheckout", "settingsItem.fastWorktreeCheckout");
label("skills", "settingsItem.agentSkills");
label("mcpServers", "settingsItem.mcpServers");
phrase("additionalTools", "追加の道具", "Additional tools", "mcp.invalid");
label("additionalTools", "settingsNav.tools");
phrase("skills", "スキル", "skills", "reference.hint", "reference.skills", "skills.unavailable", "settingsItem.showSkillsInSlashMenu", "skillSettings.use");
phrase("skills", "スキル", "skill", "skills.suggest", "skills.invalid");
phrase("skills", "スキル", "Skill", "skills.changed");
phrase("additionalTools", "追加の道具", "Additional tools", "skills.invalid");
label("showSkillsInSlashMenu", "settingsItem.showSkillsInSlashMenu");
label("conversationTools", "settingsItem.conversationTools");
label("mcpApps", "settingsItem.mcpApps");
label("conversationJson", "settingsItem.conversationJson");
label("effortDisplay", "settingsItem.effortDisplay");
label("colorThemes", "settingsItem.colorThemes");
label("textSize", "appearance.textScale");
label("accent", "appearance.accent");
label("chatInput", "settingsNav.conversation");
label("shortcuts", "settingsNav.shortcuts");
phrase("shortcuts", "キー操作", "shortcuts", "keys.device", "keys.none", "keys.resetProject");
phrase("shortcuts", "キー操作", "Shortcut", "keys.system");
phrase("shortcuts", "キー操作", "Shortcuts", "keys.saved");
phrase("shortcuts", "共通の設定", "shared shortcuts", "keys.inherited");
label("connections", "settingsNav.ai");
label("providers", "settingsItem.providers");
label("system", "settingsNav.system");
label("experiments", "settingsNav.experiments");
label("about", "settingsNav.about");
label("diagnostics", "settingsItem.diagnostics");
label("afterWork", "settings.work.heading");
label("preferredEditor", "settingsItem.preferredEditor");
phrase("preferredEditor", "いつものエディタ", "preferred editor", "preferred.choose");
label("fileOpenMode", "settingsItem.fileOpenMode");
label("preview", "openMode.preview");
label("editor", "openMode.editor");
phrase("editor", "エディタ", "editor", "openMode.help");
phrase("preview", "プレビュー", "preview", "openMode.help", "openMode.default");
label("browser", "web.title");
phrase("browser", "ブラウザー", "browser", "keys.where.preview", "web.findFailed");
phrase("browser", "ブラウザー", "browser", "web.close");
phrase("browser", "ブラウザー", "Browser", "settingsNav.preview");
label("browserLinkTarget", "settingsItem.browserLinkTarget");
label("browserFloating", "settingsItem.browserFloating");
label("browserProfile", "settingsItem.browserProfile");
label("browserSearchEngine", "settingsItem.browserSearchEngine");
label("browserCustomSearchUrl", "settingsItem.browserCustomSearchUrl");
label("androidPreview", "settingsItem.androidPreview");
label("pageRecording", "web.record");
label("browserShowClicks", "settingsItem.browserShowClicks");
label("browserShowKeys", "settingsItem.browserShowKeys");
label("previewZoom", "settingsItem.previewZoom");
label("previewTheme", "settingsItem.previewTheme");
label("previewWidth", "previewWidth.change");
phrase("previewWidth", "表示の幅", "preview width", "settingsNav.preview");
phrase("previewWidth", "プレビューの幅", "preview width", "settingsItem.previewWidth");

export type TextValues = Record<string, string | number>;
export function format(raw: string, vars?: TextValues): string {
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (slot, name: string) => Object.hasOwn(vars, name) ? String(vars[name] ?? slot) : slot);
}

// 指定した辞書の文で位置を決めてから、利用者の文字列を最後に挟む。名称自体を再翻訳・再展開しない。
// 「過去の会話」と「会話」の両方に指定があるときは、より具体的な前者を優先する。
export function displayText(key: string, raw: string, lang: NameLocale, names: DisplayNames, vars?: TextValues) {
  const slots = displaySlots.get(key);
  if (!slots) return format(raw, vars);
  const matches: { start: number; end: number; value: string }[] = [];
  for (const { id, text } of slots) {
    const value = names[id];
    if (!value) continue;
    if (!text) return value;
    const word = text[lang];
    if (!word) continue;
    for (let i = raw.indexOf(word); i !== -1; i = raw.indexOf(word, i + word.length)) {
      matches.push({ start: i, end: i + word.length, value });
    }
  }
  if (!matches.length) return format(raw, vars);
  let start = 0;
  let result = "";
  for (const match of matches.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (match.start < start) continue;
    result += format(raw.slice(start, match.start), vars) + match.value;
    start = match.end;
  }
  return result + format(raw.slice(start), vars);
}
