"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AppSettings } from "@/lib/types";
import { contrastRatio } from "@/lib/appearance";
import { avatarSrc } from "@/lib/tauri";
import clsx from "clsx";
import { useTranslation } from "@/lib/i18n";

interface Props {
  avatarPath?: string | null;
  emoji?: string;
  /** 画像が無い時の背景色。指定がなければ既定（#111827）に倒す。 */
  accentColor?: string;
  /** 画像が無く emoji も空の時の最終フォールバック文字（既定「あ」）。 */
  fallbackText?: string;
  size?: number;
  className?: string;
  title?: string;
}

// 読み込みは会話全体で一度だけ。別の画像に切り替えた後の古い応答も表示しない。
function useProfileImage(path?: string | null) {
  const [loaded, setLoaded] = useState<{ path: string; src: string }>();
  useEffect(() => {
    let active = true;
    setLoaded(undefined);
    if (path) {
      avatarSrc(path).then((src) => {
        if (active && /^data:image\//i.test(src)) setLoaded({ path, src });
      }).catch(() => {
        if (active) console.warn("本人の画像を読み込めません。文字で表示します。");
      });
    }
    return () => { active = false; };
  }, [path]);
  return loaded && loaded.path === path ? loaded.src : undefined;
}

const Profile = createContext<Props & { src?: string }>({});

export function ChatProfile({ settings, children }: { settings: AppSettings; children: ReactNode }) {
  const src = useProfileImage(settings.userAvatarPath);
  return <Profile.Provider value={{
    avatarPath: settings.userAvatarPath, src, emoji: settings.userEmoji, accentColor: settings.userAccentColor,
    title: settings.userDisplayName?.trim() || undefined,
    fallbackText: Array.from(settings.userDisplayName?.trim() || "")[0],
  }}>{children}</Profile.Provider>;
}

export function UserMessage({ children, quotable }: { children: ReactNode; quotable?: boolean }) {
  const profile = useContext(Profile);
  return <div className="unicrew-user-line">
    <div className="unicrew-user-content">
      {profile.title && <bdi className="block truncate text-right text-xs font-medium opacity-75">{profile.title}</bdi>}
      <div data-user-card="" data-quote-text={quotable ? "" : undefined}>{children}</div>
    </div>
    <div data-user-avatar="" className="select-none"><Badge {...profile} size={26} /></div>
  </div>;
}

export function UserAvatar(props: Props) {
  const profile = useContext(Profile);
  const other = useProfileImage(props.avatarPath === profile.avatarPath ? null : props.avatarPath);
  return <Badge {...props} src={other ?? (props.avatarPath === profile.avatarPath ? profile.src : undefined)} />;
}

function Badge({ src, emoji, accentColor, fallbackText, size = 36, className, title }: Props & { src?: string }) {
  const { t } = useTranslation();
  const resolvedFallback = fallbackText ?? t("settings.profile.youInitial");
  const resolvedTitle = title ?? t("settings.profile.you");
  const [failed, setFailed] = useState<string>();
  const imgUrl = src === failed ? undefined : src;
  const showEmoji = !imgUrl && !!emoji;
  const bg = imgUrl ? "#fff" : accentColor || "#111827";
  // 本人が選んだ背景色は保ち、明るい色の上だけ文字を黒にする。
  const foreground = /^#[0-9a-f]{6}$/i.test(bg) && contrastRatio("#ffffff", bg) < 4.5 ? "#000" : "#fff";

  return (
    <div
      className={clsx(
        "rounded-full shrink-0 flex items-center justify-center overflow-hidden",
        className,
      )}
      style={{
        width: size,
        height: size,
        backgroundColor: bg,
        color: imgUrl ? undefined : foreground,
        fontSize: size * 0.5,
      }}
      title={resolvedTitle}
    >
      {imgUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imgUrl}
          onError={() => setFailed(imgUrl)}
          alt={resolvedTitle}
          className="w-full h-full object-cover"
        />
      ) : showEmoji ? (
        <span>{emoji}</span>
      ) : (
        <span>{resolvedFallback}</span>
      )}
    </div>
  );
}
