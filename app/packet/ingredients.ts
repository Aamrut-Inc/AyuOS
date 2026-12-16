// The fixed parts of each Doctor Packet. Which measures to show and how to
// chart them is chosen by the AI from everything AyuOS has (catalog.ts); code
// keeps the emergency list and what's missing, which mustn't vary. This test
// version builds Cardiology only; the other types are listed so the picker
// shows what's coming.

export type DoctorType = "cardiology" | "endocrinology" | "pulmonology" | "primary_care" | "nephrology";

export interface DoctorSpec {
  id: DoctorType;
  doctor: string; // "Cardiologist"
  visit: string; // "Cardiology visit"
  available: boolean;
  unavailableReason?: string;
  // A hint for the AI's choice of measures (it may pick others).
  focus: string;
  // What a packet for this doctor would also use once those sources exist.
  notYetIncluded: string[];
  // Fixed "seek emergency care if" list. DRAFT until the team's doctor signs it off.
  emergency: string[];
}

export const DOCTORS: Record<DoctorType, DoctorSpec> = {
  cardiology: {
    id: "cardiology",
    doctor: "Cardiologist",
    visit: "Cardiology visit",
    available: true,
    focus: "resting and sleeping heart rate, heart rate variability, blood oxygen, breathing during sleep, sleep, physical activity and exercise capacity, vascular measures",
    notYetIncluded: [
      "Blood pressure and clinic vitals",
      "Cholesterol, HbA1c, kidney and other lab results",
      "Medicines and medicine history",
      "Conditions, allergies and family history",
      "ECG, echocardiogram and other test reports"
    ],
    emergency: [
      "Chest pain, pressure or tightness lasting more than a few minutes, or spreading to the arm, jaw or back",
      "Fainting, or sudden severe shortness of breath",
      "Sudden weakness or numbness of the face, arm or leg, trouble speaking, or loss of vision",
      "A very fast or irregular heartbeat with dizziness or chest pain"
    ]
  },
  endocrinology: {
    id: "endocrinology", doctor: "Endocrinologist", visit: "Endocrinology visit", available: false,
    unavailableReason: "Coming next: needs at least 14 days of glucose data", focus: "", notYetIncluded: [], emergency: []
  },
  pulmonology: {
    id: "pulmonology", doctor: "Pulmonologist", visit: "Pulmonology visit", available: false,
    unavailableReason: "Coming next", focus: "", notYetIncluded: [], emergency: []
  },
  primary_care: {
    id: "primary_care", doctor: "Primary care / GP", visit: "Primary care visit", available: false,
    unavailableReason: "Coming next", focus: "", notYetIncluded: [], emergency: []
  },
  nephrology: {
    id: "nephrology", doctor: "Nephrologist", visit: "Nephrology visit", available: false,
    unavailableReason: "Needs hospital records or lab reports", focus: "", notYetIncluded: [], emergency: []
  }
};
