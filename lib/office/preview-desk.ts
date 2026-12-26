import type { Page, PageUpdate, WebControls } from "../../components/BrowserSurface";
import type { LoginRequest, LoginResult } from "../browser-auth";
import type { jobEvidence } from "../site-inspection/history";
import { BrowserJob, jobKey, publicAddress, type BrowserState, type WorkspaceEvent } from "../browser-workspace/ownership";
import type { PageDisplay } from "../preview-display";
import type { WebState } from "../web-view";
import { recording } from "../page-recording";
import { webUrl } from "../web-address";
import type { OfficeRun } from "./types";
import { shareable } from "./shareable";

// 通常の閲覧履歴・本人のタブは扱わない。会話や権限が変わったら破棄する。
export function previewUrl(value: unknown) {
  if (!shareable(value, 2048)) return;
  const url = webUrl(value);
  if (url && publicAddress(url)) return url;
}

export class PreviewTab {
  readonly key = crypto.randomUUID();
  page: Page;
  readonly controls: {current: WebControls | null} = {current: null};
  state: WebState = {url: null, back: false, forward: false};
  phase: Exclude<PageUpdate, "blocked"> = "loading";
  navigationBlocked = false;
  display: PageDisplay = {size: "fit", theme: "system", zoom: 1};
  revision = 0;
  owner?: string;
  lastOwner?: string;
  surface?: string;
  node: HTMLDivElement | null = null;
  pinned = false;
  parked = false;
  stopped = false;
  pending = false;
  inspecting = false;
  detached = false;
  account = "";
  profileLabel = "";
  login?: LoginResult["status"] | "expired";
  connection?: LoginRequest;
  history: WorkspaceEvent[] = [];
  evidence: ReturnType<typeof jobEvidence> = [];
  readonly references = new Map<string, {tag?: string; role?: string; label?: string}>();
  failure = false;
  // この版より古い操作・認証の完了を次のタブに引き継がない。
  generation = 0;
  element = (node: HTMLDivElement | null) => { this.node = node; };
  get viewport() { return this.node?.querySelector<HTMLElement>("[data-web-area]") ?? undefined; }
  get protected() { return !!this.page.workspace; }
  get locked() { return this.stopped || this.parked || this.detached || this.login === "waiting" || this.inspecting; }
  get activity(): BrowserState {
    if (this.stopped || this.parked || this.login === "stopped") return "stopped";
    if (this.login === "expired") return "expired";
    if (this.login === "waiting") return "waiting";
    if (this.login === "failed" || this.failure || !["loading", "ready"].includes(this.phase)) return "failed";
    return this.pending || this.inspecting || this.phase === "loading" ? "working" : "ready";
  }

  constructor(readonly origin: string, readonly initial: string, private refresh: () => void,
              readonly job: BrowserJob, private release: (job: string) => void) {
    this.page = {url: initial, key: this.key, profile: "private", assisted: true, personal: !job.lead};
  }
  note(kind: string, state: BrowserState) {
    // 種類と時刻だけ。URL、選択子、応答本文、接続IDは記録しない。
    this.history = [{at: Date.now(), kind, state}, ...this.history.slice(0, 19)];
    this.refresh();
  }
  update = (phase: PageUpdate) => {
    // 移動先を断っただけなら、表示中のページと点検の予約は変わらない。
    this.navigationBlocked = phase === "blocked";
    if (phase === "blocked") return this.refresh();
    if (phase === "loading") this.revision++;
    this.phase = phase;
    if (this.protected && (phase === "failed" || phase === "problem")) {
      this.disconnect("expired");
    } else this.refresh();
  };
  status = (state: WebState) => {
    const url = previewUrl(state.url);
    const current = url?.origin === this.origin ? (this.protected ? this.origin : url.href) : null;
    if (current !== this.state.url) this.revision++;
    this.state = {url: current, back: !this.protected && state.back === true, forward: !this.protected && state.forward === true};
    this.refresh();
  };
  connected = (id?: string) => {
    this.surface = id;
    if (id) this.lastOwner = id;
    this.refresh();
  };
  visible = (id?: string) => {
    this.owner = id;
    if (id) this.lastOwner = id;
    this.refresh();
  };
  get activeRecording() {
    const state = recording.read();
    return "owner" in state && !!this.lastOwner && state.owner === this.lastOwner;
  }
  stop() {
    if (this.activeRecording) recording.stop();
  }
  private replace(workspace?: LoginRequest) {
    this.stop();
    this.references.clear();
    this.detached = false;
    this.revision++;
    this.owner = this.lastOwner = this.surface = undefined;
    this.state = {url: null, back: false, forward: false};
    this.phase = "loading";
    this.navigationBlocked = false;
    // 認証の戻り先・クエリは再生しない。元の明示URLのパスから作業を再開する。
    const url = workspace ? this.origin + new URL(this.initial).pathname : this.initial;
    this.page = {url, key: crypto.randomUUID(), profile: "private", assisted: true, personal: !this.job.lead, workspace};
  }
  authorize(request: LoginRequest) {
    if (this.stopped || this.parked || this.inspecting || this.activeRecording || request.site !== this.origin ||
        request.job !== this.job.id || !this.origin.startsWith("https://") ||
        this.connection && (this.connection.profile !== request.profile || this.connection.connectionID !== request.connectionID)) return false;
    this.connection = request;
    this.login = "success";
    this.failure = false;
    this.replace(request);
    this.note("login", "ready");
    return true;
  }
  disconnect(reason: "stopped" | "expired" = "stopped") {
    const held = this.protected || this.login === "waiting";
    if (held) this.release(this.job.id);
    this.revision++;
    this.generation++;
    this.connection = undefined;
    this.account = "";
    this.profileLabel = "";
    this.login = reason;
    if (held) {
      this.replace();
      this.detached = true;
    }
    this.note("login", reason);
  }
  reopen() {
    if (this.stopped) return;
    this.login = undefined;
    this.failure = false;
    this.replace();
    this.refresh();
  }
  suspend() {
    if (this.stopped) return;
    this.stop();
    this.references.clear();
    this.stopped = true;
    this.disconnect();
  }
  summary() {
    // 保護枠の履歴や移動先、アカウント表示名は渡さない。
    return {tab: this.key, ...this.state, status: this.phase, visible: !!this.owner,
      width: this.display.customWidth ?? "fit", appearance: this.display.theme,
      recording: this.activeRecording, pinned: this.pinned, access: this.protected ? "navigation-only" : "review",
      login: this.login === "expired" ? "stopped" : this.login};
  }
}

export class PreviewDesk {
  tabs: PreviewTab[] = [];
  selected?: PreviewTab;
  minimized = false;
  private change = 0;
  private listeners = new Set<() => void>();
  private jobs = new Map<string, BrowserJob>();
  private local = new BrowserJob("personal", "", "");
  constructor(private releaseLogin: (job: string) => void = () => {},
    readonly login?: (request: LoginRequest) => Promise<LoginResult>,
    readonly loginStatus?: (request: LoginRequest) => Promise<LoginResult>) {}
  getSnapshot = () => this.change;
  subscribe = (notify: () => void) => { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; };
  publish = () => { this.change++; for (const notify of this.listeners) notify(); };
  jobFor(run: OfficeRun | null, lead: string) {
    if (!run) return;
    const key = jobKey(run, lead);
    if (!key) return;
    const owner = this.jobs.get(key) ?? BrowserJob.forRun(run, lead);
    if (owner) this.jobs.set(key, owner);
    return owner;
  }
  reconcile(run: OfficeRun | null) {
    for (const [key, job] of this.jobs) {
      const current = jobKey(run, job.lead) === key;
      if (current || job.parked(run)) {
        for (const tab of this.owned(job)) {
          if (tab.parked === !current) continue;
          tab.parked = !current;
          if (!current) {
            tab.stop();
            if (tab.protected || tab.login === "waiting" || tab.connection) tab.disconnect();
          }
          tab.revision++;
          this.publish();
        }
        continue;
      }
      this.jobs.delete(key);
      // 終了したJobの非表示・非固定タブだけ片付ける。表示中・固定中は本人に残す。
      for (const tab of this.owned(job)) {
        if ((tab !== this.selected || this.minimized) && !tab.pinned && !tab.activeRecording) this.close(tab);
        else tab.suspend();
      }
    }
  }
  add(url: URL, job = this.local, background = false) {
    if (this.tabs.length >= 4 || !background && this.selected?.activeRecording) return;
    const tab = new PreviewTab(url.origin, url.href, this.publish, job, this.releaseLogin);
    this.tabs = [...this.tabs, tab];
    if (!this.selected) {
      this.selected = tab;
      this.minimized = background;
    } else if (!background) {
      this.focus(tab);
    }
    this.publish();
    return tab;
  }
  openPersonal(input: string) {
    const url = previewUrl(input);
    if (!url || url.protocol !== "https:" || url.search || url.hash) return false;
    return !!this.add(url);
  }
  owned(job: BrowserJob) {
    return this.tabs.filter((tab) => tab.job === job && !tab.stopped);
  }
  byId(key: unknown, job?: BrowserJob) {
    const list = job ? this.owned(job) : this.tabs;
    if (key !== undefined) return list.find((v) => v.key === key);
    return this.selected && list.includes(this.selected) ? this.selected : list.at(-1);
  }
  private leave() {
    const tab = this.selected;
    if (tab && (tab.protected || tab.login === "waiting" || tab.connection)) tab.disconnect();
  }
  minimize() {
    if (this.selected?.activeRecording) return;
    this.leave();
    this.minimized = true;
    this.publish();
  }
  focus(tab: PreviewTab) {
    if (!this.tabs.includes(tab) || this.selected !== tab && this.selected?.activeRecording) return false;
    if (this.selected !== tab) this.leave();
    this.selected = tab;
    this.minimized = false;
    this.publish();
    return true;
  }
  close(tab: PreviewTab) {
    if (!this.tabs.includes(tab)) return false;
    tab.suspend();
    this.tabs = this.tabs.filter((v) => v !== tab);
    if (this.selected === tab) this.selected = this.tabs.at(-1);
    this.publish();
    return true;
  }
  clear = () => {
    for (const tab of this.tabs) tab.suspend();
    this.jobs.clear();
    this.local = new BrowserJob("personal", "", "");
    this.tabs = [];
    this.selected = undefined;
    this.minimized = false;
    this.publish();
  };
}
