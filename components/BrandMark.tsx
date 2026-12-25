import Image from "next/image";

const mark = process.env.NEXT_PUBLIC_UNICREW_MARK;

/**
 * 製品名「UNICREW」の横に付ける印。窓やタスクバーに出るアプリのアイコンと同じ絵
 * （next.config.ts が src-tauri/icons から読む）。絵が無い環境（試験など）では何も出さない。
 */
export function BrandMark({ size = 16, className = "" }: { size?: number; className?: string }) {
  if (!mark) return null;
  return <Image unoptimized src={mark} width={size} height={size} alt="" aria-hidden="true" data-brand-mark=""
    className={"shrink-0 " + className} style={{ width: size, height: size }} />;
}
