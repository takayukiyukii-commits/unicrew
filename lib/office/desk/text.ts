import { getLocale } from "../../i18n";
import { containsManual, shareable } from "../shareable";
import type { Office } from "../types";

export const words = (ja: string, en: string) => getLocale() === "en" ? en : ja;
/** 端末に出せない文の代わり。 */
export const hidden = () => words("PCでのみ表示", "Visible on PC only");
/** 鍵に見える文と、担当の個別の指示の引用は、端末に出さない。 */
export const clean = (office: Office, text: string) => shareable(text) && !containsManual(office, text);
export const visible = (office: Office, text: string) => clean(office, text) ? text : hidden();
/** 長い文の頭だけ。絵文字の途中では切らない。 */
export const head = (text: string, max: number) =>
  text.length <= max ? text : text.slice(0, /[\ud800-\udbff]/.test(text[max - 1]) ? max - 1 : max);
export const idOf = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{1,120}$/.test(value) && !Object.hasOwn(Object.prototype, value);
export const count = (value: unknown, max: number) => Number.isInteger(value) && value as number > 0 ? Math.min(value as number, max) : 0;
