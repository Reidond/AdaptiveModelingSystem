/**
 * Thesis table 4.5 ("Results at P = 16") — REFERENCE ONLY, labelled "reported in thesis"
 * (SPEC §9: thesis values are never presented as computed output). `ams scaling` prints them next
 * to the numbers computed by the virtual cluster.
 */
import type { SchedMode } from "../scheduler/listsched.ts";
import type { ScenarioKind } from "./scenarios.ts";

export interface ReportedRow {
  /** T(16) in seconds. */
  time: number;
  speedup: number;
  efficiency: number;
}

export const THESIS_TABLE_4_5: {
  table: string;
  p: number;
  label: string;
  rows: Record<ScenarioKind, Record<SchedMode, ReportedRow>>;
} = {
  table: "4.5",
  p: 16,
  label: "reported in thesis (reference only)",
  rows: {
    hotspots: {
      static: { time: 19.7, speedup: 6.0, efficiency: 0.38 },
      dynamic: { time: 14.3, speedup: 8.25, efficiency: 0.52 },
      "dynamic-ml": { time: 12.7, speedup: 9.27, efficiency: 0.58 },
    },
    multilayer: {
      static: { time: 25.4, speedup: 5.98, efficiency: 0.37 },
      dynamic: { time: 18.1, speedup: 8.4, efficiency: 0.52 },
      "dynamic-ml": { time: 15.8, speedup: 9.64, efficiency: 0.6 },
    },
    multiphysics: {
      static: { time: 32.1, speedup: 5.92, efficiency: 0.37 },
      dynamic: { time: 22.8, speedup: 8.33, efficiency: 0.52 },
      "dynamic-ml": { time: 20.0, speedup: 9.5, efficiency: 0.59 },
    },
  },
};
