// 見出しと行の構成は T3 Code settingsLayout を調整。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { ComponentProps, ReactNode } from "react";
import { SETTINGS, type SettingDef, type SettingIcon, type SettingTone } from "@/lib/settings-registry";
import { settingIcons } from "@/lib/setting-icons";

export type Mark = Pick<SettingDef, "icon" | "tone">;
const marks = new Map<string, Mark>(SETTINGS.map(item=>[item.id,item]));
const appearanceMarks = {
  mode: ["SunMoon","amber"], contrast: ["Contrast","slate"], motion: ["Footprints","green"],
  grayscale: ["Blend","slate"], textScale: ["ALargeSmall","blue"],
} satisfies Record<string, [SettingIcon, SettingTone]>;
for (const [name,[icon,tone]] of Object.entries(appearanceMarks)) marks.set(name,{icon,tone});

export function SettingTile({item,size="row"}: {
  item: string | Mark;
  size?: "nav" | "page" | "row" | "heading";
}) {
  const mark = typeof item === "string" ? marks.get(item) : item;
  if (!mark) return null;
  const Icon = settingIcons[mark.icon];
  return <span className="set-tile" data-size={size} data-tone={mark.tone} aria-hidden="true">
    <Icon size={size==="page"?22:size==="row"?17:15} />
  </span>;
}

export function SettingGroup({item,heading,children,...props}: ComponentProps<"div"> & {
  item: string | Mark; heading: ReactNode;
}) {
  return <section className="set-group">
    <div className="set-heading"><SettingTile item={item} size="heading"/>{heading}</div>
    <div {...props} className={"set-box "+(props.className??"")}>{children}</div>
  </section>;
}

export function SettingRow({item,children,...props}: ComponentProps<"label"> & {item: string | Mark}) {
  return <label {...props} className="set-row"><SettingTile item={item}/>{children}</label>;
}
