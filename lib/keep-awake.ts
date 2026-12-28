/**
 * AI の作業中は PC をスリープさせない：いつ出していつ外すかの判断（2026-12-13 段1）。
 *
 * - どれかのペインで AI が作業中なら出す。全部止まったら60秒待ってから外す（短い待ちで出し入れを繰り返さない）
 * - 待っている間に作業が始まったら、その待ちを取り消す（Codex の見直し R11）
 * - 設定を切ったら、待たずにすぐ外す
 * - 出す・外すは Rust（set_keep_awake）が返した結果で状態を持つ。効かない PC では「起こしておく」と出さない
 * - Claude はタイトルの合図で作業中が確かに分かる。他の AI は出力からの推定（最後の出力から60秒は作業中と読む）。
 *   出力しない長い処理は60秒で外れることがある（設定の説明に書く）
 */

export interface KeepAwakeStatus {
  supported: boolean;
  active: boolean;
}

export const RELEASE_DELAY_MS = 60_000;

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

export class KeepAwakeController {
  private status: KeepAwakeStatus = { supported: true, active: false };
  private pending: unknown = null;
  private wantOn = false;
  private busy: Promise<void> = Promise.resolve();

  constructor(
    private readonly setFn: (on: boolean) => Promise<KeepAwakeStatus>,
    private readonly onChange: (s: KeepAwakeStatus) => void = () => {},
    private readonly timers: Timers = {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    },
    private readonly releaseDelayMs = RELEASE_DELAY_MS,
  ) {}

  get current(): KeepAwakeStatus {
    return this.status;
  }

  /** 作業中のペインがあるか・設定がオンか、が変わるたびに呼ぶ。 */
  private sharing=false;
  update(anyWorking: boolean, enabled: boolean, sharing=false): void {
    const stoppedSharing=this.sharing&&!sharing;
    this.sharing=sharing;
    if (sharing) {
      this.cancelPending();
      this.apply(true);
      return;
    }
    if (!enabled||stoppedSharing&&!anyWorking) {
      this.cancelPending();
      this.apply(false);
      return;
    }
    if (anyWorking) {
      this.cancelPending();
      this.apply(true);
      return;
    }
    // 作業が止まった：すぐには外さず待つ（すでに待っている／外れているなら何もしない）
    if (this.wantOn && this.pending === null) {
      this.pending = this.timers.setTimeout(() => {
        this.pending = null;
        this.apply(false);
      }, this.releaseDelayMs);
    }
  }

  /** アプリを閉じるとき・画面を外すとき。 */
  dispose(): void {
    this.cancelPending();
    this.apply(false);
  }

  private cancelPending(): void {
    if (this.pending !== null) {
      this.timers.clearTimeout(this.pending);
      this.pending = null;
    }
  }

  private apply(on: boolean): void {
    if (this.wantOn === on) return;
    this.wantOn = on;
    // 出し入れの順番を守る（前の呼び出しが終わってから次を出す）
    this.busy = this.busy.then(async () => {
      try {
        const s = await this.setFn(on);
        this.status = s;
      } catch {
        this.status = { supported: this.status.supported, active: false };
      }
      this.onChange(this.status);
    });
  }

  /** 試験用：出し入れが終わるのを待つ。 */
  settled(): Promise<void> {
    return this.busy;
  }
}
