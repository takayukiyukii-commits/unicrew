import type { AppSettings } from "./types";

/** Older releases did not save homeView: the first launch after updating opens chat. */
export function initialHomeView(settings: Pick<AppSettings, "homeView">): "chat" | "office" {
  return settings.homeView === "office" ? "office" : "chat";
}
