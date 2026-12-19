import { askUser } from "../ask-user";
import { lastDelegation } from "./delegated-task";
import { hasProviderWork } from "./provider-tasks";
import type { OfficeRun } from "./types";

interface Place {
  run: () => OfficeRun | null;
  /** いま開いている会話 */
  officeId: () => string | undefined;
  /** この窓で動かしている会話か */
  current: (officeId: string) => boolean;
  stop: () => void;
}

/** 動いている依頼の目印。動いていなければ空。許可を待っている間も、仕事は終わっていない */
function jobOf(run: OfficeRun | null) {
  if (!run) return "";
  const background = Object.entries(run.staff ?? {}).filter(([, state]) => hasProviderWork(state))
    .map(([id, state]) => [id, state.providerTasks]);
  return run.busy || run.permissions?.length || background.length
    ? JSON.stringify([run.officeId, run.log.findLast((m) => m.kind === "boss")?.id, background]) : "";
}

/** 担当に直接頼んだ会話から止められるか。頼んだ AI だけが作業中か、その AI が許可を待っているときに限る。 */
export function canStopDirect(run: OfficeRun, staffId: string): boolean {
  return !lastDelegation(run, staffId) && run.awaiting.length === 1 && run.awaiting[0] === staffId && (run.staff[staffId]?.status === "working" ? run.busy
    : run.permissions.some((p) => p.staffId === staffId));
}

/** 確かめてから止める。待つ間も作業は進むので、答えの後は「同じ依頼がまだ動いているか」で見る。 */
export async function askStopJob(place: Place, body: string): Promise<void> {
  const asked = jobOf(place.run());
  const id = place.run()?.officeId;
  if (!asked || !id || place.officeId() !== id) return;
  if (!await askUser(body)) return;
  if (jobOf(place.run()) === asked && place.officeId() === id && place.current(id)) place.stop();
}
