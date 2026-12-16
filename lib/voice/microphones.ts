// T3 Code 64fe9a63 apps/web/src/speech/{microphoneOrder,browserMicrophones}.ts を変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export type MicChoice = { kind: "default" } | { kind: "device"; deviceId: string; label: string };
export type AudioInput = Pick<MediaDeviceInfo, "deviceId" | "label">;
const system: MicChoice = { kind: "default" };
const aliases = new Set(["", "default", "communications"]);
export const micId = (item: MicChoice) => item.kind === "device" ? item.deviceId : "";

export function micOrder(saved: unknown): MicChoice[] {
  const order: MicChoice[] = [];
  const ids = new Set<string>();
  if (Array.isArray(saved)) {
    for (const entry of saved.slice(0, 32)) {
      if (entry?.kind === "default" && !ids.has("")) {
        ids.add("");
        order.push(system);
      }
      if (entry?.kind !== "device" || typeof entry.deviceId !== "string" ||
          entry.deviceId.length > 512 || typeof entry.label !== "string" ||
          aliases.has(entry.deviceId) || ids.has(entry.deviceId)) continue;
      order.push({ kind: "device", deviceId: entry.deviceId, label: entry.label.slice(0, 160) });
      ids.add(entry.deviceId);
    }
  }
  if (!ids.has("")) order.push(system);
  return order;
}

export function remainingInputs(choices: MicChoice[], devices: AudioInput[]): AudioInput[] {
  const known = new Set(choices.map(micId));
  return devices.filter(({ deviceId, label }) => {
    if (!label || aliases.has(deviceId) || known.has(deviceId)) return false;
    known.add(deviceId);
    return true;
  });
}

export function preferredInput(choices: MicChoice[], devices: AudioInput[]) {
  // 許可の前は機器のIDが空。保存した最初の候補を明示し、勝手に別のマイクを使わない。
  if (devices.every((device) => !device.deviceId)) return choices[0] ?? system;
  return choices.find((entry) =>
    entry.kind === "default" || devices.some((item) => item.deviceId === entry.deviceId)) ?? system;
}

export function moveMic(choices: MicChoice[], from: number, delta: number) {
  const to = Math.max(0, Math.min(choices.length - 1, from + delta));
  if (from < 0 || from >= choices.length || from === to) return choices;
  const result = [...choices];
  const [entry] = result.splice(from, 1);
  result.splice(to, 0, entry);
  return result;
}

export async function audioInputs(): Promise<AudioInput[]> {
  return (await navigator.mediaDevices.enumerateDevices())
    .filter((device) => device.kind === "audioinput")
    .map(({ deviceId, label }) => ({ deviceId, label }));
}

export async function microphoneId(saved: unknown) {
  const choices = micOrder(saved);
  if (choices[0].kind === "default") return "";
  const devices = await audioInputs();
  return micId(preferredInput(choices, devices));
}
