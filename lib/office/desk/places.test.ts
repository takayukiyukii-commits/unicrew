// 端末に出す作業場所の印と名前。
import { afterEach, expect, it } from "vitest";
import { projectRoot } from "../../project-preferences";
import { listProjects } from "../project-list";
import { closedProjects } from "../store";
import { deskFixture, makeOffice } from "./desk.fixture";
import { folderLabel, listPlaces, placeMark, placeOf } from "./places";

afterEach(() => localStorage.clear());

it("同じフォルダの印は、書き方が違っても、読み直しても同じ。場所の名前は印から読み取れない", () => {
  deskFixture();
  const mark = placeMark("D:\\Work\\Sample");
  expect(placeMark("d:/work/sample/")).toBe(mark);
  expect(placeMark("D:/Work/Sample")).toBe(mark);
  expect(placeMark("D:/Work/Other")).not.toBe(mark);
  expect(mark).toMatch(/^[0-9a-f]{32}$/);
  const salt = localStorage.getItem("unicrew.desk.place.v1");
  expect(salt).toBeTruthy();
  // 別の PC では、同じフォルダでも違う印になる
  localStorage.setItem("unicrew.desk.place.v1", crypto.randomUUID());
  expect(placeMark("D:/Work/Sample")).not.toBe(mark);
  localStorage.setItem("unicrew.desk.place.v1", salt!);
  expect(placeMark("D:/Work/Sample")).toBe(mark);
});

it("場所は PC の「新しい会話」と同じ順で、会話の印と必ず一致する", () => {
  const offices = [makeOffice("a", { workspace: "D:/one", updatedAt: 5 }), makeOffice("b", { workspace: "D:/two", updatedAt: 9 }),
    makeOffice("c", { workspace: "D:/wt/feature", worktree: { root: "D:/wt/feature", source: "D:/one", branch: "x" } as never, updatedAt: 3 }),
    makeOffice("d", { workspace: null })];
  deskFixture();
  const places = listPlaces(offices);
  expect(places.map((place) => place.root)).toEqual(listProjects(offices, closedProjects()).map((project) => project.root));
  for (const office of offices) if (projectRoot(office)) expect(places.some((place) => place.id === placeOf(office))).toBe(true);
  expect(places.some((place) => place.id === placeOf(offices[3]))).toBe(false);
  expect(listPlaces(offices)).toBe(places);
});

it("フォルダの名前は末尾2つまでで、PC のユーザー名を出さない", () => {
  expect(folderLabel("C:\\Users\\someone\\Documents\\site")).toBe("Documents/site");
  expect(folderLabel("C:\\Users\\someone\\site")).toBe("site");
  expect(folderLabel("C:\\Users\\someone")).toBe("ホームフォルダ");
  expect(folderLabel("/Users/someone/dev/app")).toBe("dev/app");
  expect(folderLabel("\\\\wsl$\\Ubuntu\\home\\someone\\app")).toBe("app");
  expect(folderLabel("D:/company/products/site")).toBe("products/site");
});
