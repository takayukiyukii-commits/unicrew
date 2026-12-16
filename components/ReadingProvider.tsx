"use client";

import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { applySurfaces, type SurfaceSettings } from "@/lib/surfaces";
import { applyReading, fontSize, fontStack, type ReadingSettings } from "@/lib/reading";

const TerminalText = createContext({
  fontFamily: fontStack("terminal", undefined), fontSize: fontSize("terminal", undefined),
});

export function useTerminalText() {
  return useContext(TerminalText);
}

export function ReadingProvider({ settings, children }: { settings: ReadingSettings & SurfaceSettings; children: ReactNode }) {
  const { appearanceContrast, glassOpacity, panelAnimationDurationMs } = settings;
  useLayoutEffect(() => {
    applySurfaces(document.documentElement, { appearanceContrast, glassOpacity, panelAnimationDurationMs });
  }, [appearanceContrast, glassOpacity, panelAnimationDurationMs]);
  const { interfaceFont, interfaceSize, chatFont, chatSize, codeFont, codeSize, terminalFont, terminalSize, fontSmoothing, wordWrap } = settings;
  useLayoutEffect(() => {
    applyReading(document.documentElement, { interfaceFont, interfaceSize, chatFont, chatSize, codeFont, codeSize, fontSmoothing, wordWrap });
  }, [interfaceFont, interfaceSize, chatFont, chatSize, codeFont, codeSize, fontSmoothing, wordWrap]);
  const value = useMemo(() => ({
    fontFamily: fontStack("terminal", terminalFont),
    fontSize: fontSize("terminal", terminalSize),
  }), [terminalFont, terminalSize]);
  return <TerminalText.Provider value={value}>{children}</TerminalText.Provider>;
}
