"use client";

import { isTauri } from "./tauri";

export interface OtelStatus {
  available: boolean;
  active: boolean;
}

export interface MeasurementReview {
  endpoint: string;
  body: string;
  ticket: string;
  totals: { attempts: number; failed: number; closed: number; elapsedMs: number };
}

async function command<T>(name: string, args?: Record<string, unknown>) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(name, args);
}

export function observabilityStatus(): Promise<OtelStatus> {
  return isTauri() ? command<OtelStatus>("observability_status")
    : Promise.resolve({ available: false, active: false });
}

export function countMeasurements(active: boolean) {
  return command<void>("observability_set", { active });
}

export async function reviewMeasurements() {
  const review = await command<MeasurementReview>("observability_prepare");
  if (review.endpoint !== "http://127.0.0.1:4318/v1/metrics" || !review.ticket || !review.body) {
    throw new Error("MEASUREMENTS_CHANGED");
  }
  return review;
}

// 呼び出し元で送信先・本文を差し替えることはできない。
export function sendMeasurements(review: MeasurementReview) {
  return command<void>("observability_send", { ticket: review.ticket });
}
