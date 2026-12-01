// Types for test/smoke/core.mjs (TS-38), so test/smoke-core.test.ts typechecks.

export declare const SMOKE_TEXT: string;
export declare const SMOKE_KEY: string;
export declare const SMOKE_REQUEST_ID: string;

export declare const SMOKE_RESPONSE: {
  request_id: string;
  model: string;
  detections: { text: string; type: string; start: number; end: number; entity_id: string }[];
  usage: { characters: number; cost_eur: string };
  placeholder_text: string;
  placeholders: { placeholder: string; entity_id: string; type: string; text: string }[];
};

export declare const EXPECTED_DETECTIONS: {
  text: string;
  type: string;
  start: number;
  end: number;
  codePointStart: number;
  codePointEnd: number;
  entityId: string;
}[];

export interface Tripwire {
  installed: boolean;
  calls(): number;
  restore(): void;
}

/** Swaps target.fetch for a rejecting tripwire if it can. Never throws. */
export declare function installTripwire(target: object): Tripwire;

export interface SmokeOptions {
  OpamiProtect: new (options: any) => { detect(p: any): Promise<any> };
  restore: (text: string, list: any) => string;
  apiKey: string | undefined;
  expectedVersion: string;
}

/** Runs the one smoke call and throws Error("smoke check failed: <name>[: <detail>]") on the first failed check. */
export declare function runSmoke(options: SmokeOptions): Promise<string>;
