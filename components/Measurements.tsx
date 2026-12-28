"use client";

import { SettingGroup } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  countMeasurements, observabilityStatus, reviewMeasurements, sendMeasurements,
  type MeasurementReview, type OtelStatus,
} from "@/lib/observability";

export function Measurements() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<OtelStatus | null>(null);
  const [review, setReview] = useState<MeasurementReview | null>(null);
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    let open = true;
    observabilityStatus().then((s) => { if (open) setStatus(s); })
      .catch(() => { if (open) setNotice("measure.failed"); });
    return () => { open = false; };
  }, []);
  useEffect(() => {
    if (!review) return;
    const timer = window.setTimeout(() => {
      setReview(null);
      setNotice("measure.expired");
    }, 90_000);
    return () => window.clearTimeout(timer);
  }, [review]);

  async function act(op: "start" | "stop" | "review" | "send") {
    if (locked.current || !status?.available) return;
    locked.current = true;
    setWorking(true);
    setNotice("");
    setReview(null);
    try {
      if (op === "start" || op === "stop") {
        await countMeasurements(op === "start");
        setStatus({ ...status, active: op === "start" });
        setNotice(op === "start" ? "measure.started" : "measure.stopped");
      }
      if (op === "review") setReview(await reviewMeasurements());
      if (op === "send" && review) {
        await sendMeasurements(review);
        setNotice("measure.sent");
      }
    } catch (err) {
      setNotice(String(err) === "MEASUREMENTS_CHANGED" ? "measure.expired"
        : op === "send" ? "measure.uncertain" : "measure.failed");
    } finally {
      locked.current = false;
      setWorking(false);
    }
  }

  if (status && !status.available) return null;
  const btn = "rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-[12.5px] disabled:opacity-50";
  return (
    <SettingGroup item="measurements" heading={<h4 tabIndex={-1} data-testid="setting-measurements" className="text-[13px] font-semibold">
        {t("settingsItem.measurements")}
      </h4>} className="min-w-0 rounded-xl border border-[var(--color-border)] p-4 space-y-2">
      <p className="text-[12px] leading-relaxed">{t("measure.about")}</p>
      <p className="text-[12px] text-[var(--color-muted)] break-words">{t("measure.destination")}</p>
      {status && <div className="flex flex-wrap gap-2">
        <button type="button" data-measure={status.active ? "stop" : "start"} className={btn} disabled={working}
          onClick={() => void act(status.active ? "stop" : "start")}>
          {t(status.active ? "measure.stop" : "measure.start")}
        </button>
        {status.active && !review && <button type="button" data-measure="review" className={btn} disabled={working}
          onClick={() => void act("review")}>{t("measure.review")}</button>}
      </div>}
      {review && <div className="min-w-0 space-y-2 text-[12px]" data-measure="preview">
        <p className="font-medium">{t("measure.summary", { ...review.totals })}</p>
        <code dir="ltr" className="block break-all">{review.endpoint}</code>
        <pre dir="ltr" className="max-h-56 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-black/5 p-2 text-[11px]">{review.body}</pre>
        <p>{t("measure.confirm")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-measure="cancel" className={btn} onClick={() => setReview(null)}>{t("common.cancel")}</button>
          <button type="button" data-measure="send" className={btn} onClick={() => void act("send")}>{t("measure.send")}</button>
        </div>
      </div>}
      <p role="status" aria-live="polite" className="text-[12px]">
        {working ? t("measure.wait") : notice && t(notice)}
      </p>
    </SettingGroup>
  );
}
