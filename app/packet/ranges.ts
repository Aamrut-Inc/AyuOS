// Normal ranges for readings that don't come with one (wearables), and the
// thresholds for the "changed" and "urgent" flags, keyed by measure id
// ("<provider>:<metric_type>", see catalog.ts). Code, not AI: the values in
// docs/doctor-packet/TEMPLATE.md §6, proposed for review by the team's
// doctor. Adults only; not adjusted for age or sex yet. A measure missing
// here has no agreed range: it is charted as a trend and never flagged as out
// of range.

export interface Range {
  low: number | null;
  high: number | null;
  label: string;
  basis: string;
}

export const RANGES: Record<string, Range> = {
  "oura:sleep_lowest_heart_rate": { low: 40, high: 100, label: "40–100 bpm", basis: "adult resting; wide so fit people aren't flagged" },
  "whoop:resting_heart_rate": { low: 40, high: 100, label: "40–100 bpm", basis: "adult resting" },
  "oura:oxygen_saturation": { low: 95, high: null, label: "95% or more", basis: "nightly average" },
  "whoop:oxygen_saturation": { low: 95, high: null, label: "95% or more", basis: "nightly average" },
  "oura:sleep_respiratory_rate": { low: 12, high: 20, label: "12–20 /min", basis: "adult, during sleep" },
  "oura:sleep_total_duration": { low: 7, high: 9, label: "7–9 h", basis: "AASM adult recommendation" },
  "oura:sleep_efficiency": { low: 85, high: null, label: "85% or more", basis: "common clinical cut-off" }
};

// SpO2: share of nights below this that is worth a flag even when the
// average is normal.
export const SPO2_MEASURES = new Set(["oura:oxygen_saturation", "whoop:oxygen_saturation"]);
export const SPO2_LOW_NIGHT = 92;
export const SPO2_LOW_NIGHT_SHARE = 0.2;

// A change between the last 90 days and the 90 before, in the direction
// that is usually worse. Provisional: to be confirmed by the team's doctor.
export interface ChangeRule {
  worse: "up" | "down";
  by: number;
  relative: boolean;
  label: string;
}
const up = (by: number, label: string): ChangeRule => ({ worse: "up", by, relative: false, label });
const downRel = (by: number, label: string): ChangeRule => ({ worse: "down", by, relative: true, label });

export const CHANGE_RULES: Record<string, ChangeRule> = {
  "oura:sleep_lowest_heart_rate": up(5, "up 5 bpm or more"),
  "whoop:resting_heart_rate": up(5, "up 5 bpm or more"),
  "oura:sleep_average_heart_rate": up(5, "up 5 bpm or more"),
  "oura:sleep_average_hrv": downRel(0.15, "down 15% or more"),
  "oura:heart_rate_variability_sdnn": downRel(0.15, "down 15% or more"),
  "whoop:heart_rate_variability_rmssd": downRel(0.15, "down 15% or more"),
  "oura:oxygen_saturation": { worse: "down", by: 1, relative: false, label: "down 1 point or more" },
  "oura:sleep_respiratory_rate": up(1.5, "up 1.5 /min or more"),
  "oura:sleep_total_duration": { worse: "down", by: 0.5, relative: false, label: "down 30 min or more" },
  "oura:steps": downRel(0.25, "down 25% or more"),
  "oura:active_time": downRel(0.25, "down 25% or more"),
  "oura:workout_duration": downRel(0.25, "down 25% or more")
};

// Urgent: shown at the top of the warning-signs section.
export const URGENT_RULES: Record<string, { below?: number; above?: number; text: string }> = {
  "oura:oxygen_saturation": { below: 90, text: "average nightly blood oxygen below 90%" },
  "whoop:oxygen_saturation": { below: 90, text: "average nightly blood oxygen below 90%" },
  "oura:sleep_lowest_heart_rate": { above: 120, text: "average resting heart rate above 120 bpm" },
  "whoop:resting_heart_rate": { above: 120, text: "average resting heart rate above 120 bpm" }
};

// Fewer days than this in a 90-day window and a summary is marked "limited data".
export const MIN_DAYS = 30;
