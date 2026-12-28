// @vitest-environment node
import { expect, it } from "vitest";
import { questionParts } from "./question";

it("理由と選択肢を出し、古い質問や飛び番の質問も失わない", () => {
  const q = questionParts("どれ？\n理由：準備のため\n1. 朝\n2. 夜");
  expect(q.reason).toBe("準備のため");
  expect(q.choices).toEqual(["1. 朝", "2. 夜"]);
  expect(questionParts("1.1\n2.2").choices).toEqual([]);
  expect(questionParts("どれ？").body).toBe("どれ？");
  expect(questionParts("1. 朝\n3. 夜").choices).toEqual([]);
});
