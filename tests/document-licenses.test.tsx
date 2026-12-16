import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DocumentLicenses } from "@/components/DocumentLicenses";
import { setLocale } from "@/lib/i18n";
import saved from "../THIRD_PARTY_LICENSES/document-viewers/licenses.json";

it("「UNICREW について」から、部品ごとに許諾文を開ける。無い部品は判定不能と出す", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = (details: Element) => act(async () => {
    (details as HTMLDetailsElement).open = true;
    details.dispatchEvent(new Event("toggle"));
    await new Promise((done) => setTimeout(done));
  });
  const row = (name: string) => [...host.querySelectorAll("details details")].find((d) => d.querySelector("summary")!.textContent!.startsWith(name + " "))!;
  await act(async () => root.render(<DocumentLicenses />));
  expect(host.querySelectorAll("details")).toHaveLength(1);
  await open(host.querySelector("details")!);
  await vi.waitFor(() => expect(host.querySelectorAll("details details")).toHaveLength(saved.items.length));
  expect(host.querySelector("pre")).toBeNull();
  await open(row("i18next"));
  expect(host.querySelector("pre")!.textContent).toContain("Permission is hereby granted");
  const unknown = saved.items.find((item) => !item.texts.length)!;
  await open(row(unknown.name));
  expect(row(unknown.name).textContent).toContain("判定不能");
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
