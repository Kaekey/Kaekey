// Conformance test for a SayoDevice v2 protocol core (ABI v1, wasm/SAYODEVICE-ABI.md).
//
//   npm run test:core:sayodevice                             # tests public/wasm/sayodevice_core.wasm
//   node wasm/test-sayodevice-core.ts path/to/other.wasm     # e.g. a Rust build
//
// Golden vectors: wasm/fixtures/sayodevice-*.json (observed from sayodevice.com WebHID traffic).

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CMD,
  SAYO_REPORT_SIZE,
  SayoCoreError,
  SayoDeviceCore,
  type AnalogKeyRecord,
} from "../src/lib/core/sayodevice-core.ts";

const here = dirname(fileURLToPath(import.meta.url));
const wasmPath = process.argv[2] ?? join(here, "..", "public", "wasm", "sayodevice_core.wasm");
const core = await SayoDeviceCore.load(readFileSync(wasmPath));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));

let pass = 0;
const fails: string[] = [];
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else fails.push(`${name}\n    got  ${g}\n    want ${w}`);
}
function throws(name: string, fn: () => unknown) {
  try {
    fn();
    fails.push(`${name}\n    expected throw, succeeded`);
  } catch (e) {
    if (e instanceof SayoCoreError) pass++;
    else fails.push(`${name}\n    expected SayoCoreError, got ${e}`);
  }
}

interface EncodeVector { name: string; args: Record<string, unknown>; hex: string; source?: string }
interface DecodeVector { name: string; args?: Record<string, unknown>; reply: string; expect: unknown; source?: string }
interface Fixture { encode: EncodeVector[]; decode: DecodeVector[] }

const fixtureDir = join(here, "fixtures");
const files = readdirSync(fixtureDir).filter((f) => f.startsWith("sayodevice-") && f.endsWith(".json")).sort();
if (!files.length) throw new Error("no sayodevice-*.json fixtures found");

for (const file of files) {
  const fx: Fixture = JSON.parse(readFileSync(join(fixtureDir, file), "utf8"));

  for (let i = 0; i < fx.encode.length; i++) {
    const v = fx.encode[i];
    const label = `${file} encode[${i}] ${v.name} (${v.source ?? ""})`;
    let got: Uint8Array;
    switch (v.name) {
      case "device_info": got = core.deviceInfo().report; break;
      case "device_name": got = core.deviceName().report; break;
      case "system_info": got = core.systemInfo().report; break;
      case "save_all": got = core.saveAll().report; break;
      case "hall_info_um": got = core.hallInfoUm(v.args.keyIndex as number).report; break;
      case "get_analog_key2": got = core.getAnalogKey2(v.args.keyIndex as number).report; break;
      case "set_analog_key2":
        got = core.setAnalogKey2(v.args.keyIndex as number, v.args.record as AnalogKeyRecord).report;
        break;
      default:
        throw new Error(`unknown encode vector: ${v.name}`);
    }
    eq(label, hex(got), v.hex);
  }

  for (let i = 0; i < fx.decode.length; i++) {
    const v = fx.decode[i];
    const label = `${file} decode[${i}] ${v.name} (${v.source ?? ""})`;
    const reply = unhex(v.reply);
    let got: unknown;
    switch (v.name) {
      case "device_info": got = core.decodeDeviceInfo(reply); break;
      case "device_name": got = core.decodeDeviceName(reply); break;
      case "system_info": got = core.decodeSystemInfo(reply); break;
      case "save_all": core.decodeSaveAll(reply); got = true; break;
      case "hall_info_um": got = core.decodeHallInfoUm(reply); break;
      case "analog_key2": got = core.decodeAnalogKey2(reply, v.args!.keyIndex as number); break;
      default:
        throw new Error(`unknown decode vector: ${v.name}`);
    }
    eq(label, got, v.expect);
  }
}

// Rules & matching checks
eq("rtEnabled(0)", core.rtEnabled(0), false);
eq("rtEnabled(1)", core.rtEnabled(1), true);
eq("rtEnabled(2)", core.rtEnabled(2), true);
eq("rtEnabled(4)", core.rtEnabled(4), true);
eq("withRtEnabled(0, true) defaults to 2", core.withRtEnabled(0, true), 2);
eq("withRtEnabled(1, true) preserves 1", core.withRtEnabled(1, true), 1);
eq("withRtEnabled(4, true) preserves 4", core.withRtEnabled(4, true), 4);
eq("withRtEnabled(2, false) -> 0", core.withRtEnabled(2, false), 0);

const reqAk0 = core.getAnalogKey2(0);
eq("report size 1023", reqAk0.report.length, SAYO_REPORT_SIZE);
eq("matches matching reply", core.matches(reqAk0, reqAk0.report), true);
const pushFrame = new Uint8Array(63);
pushFrame[0] = 0x00; // unsolicited push echo
pushFrame[5] = CMD.analogKey2;
eq("ignores unsolicited echo=0x00 frame", core.matches(reqAk0, pushFrame), false);

// Error handling: bad checksum, error status 0x10, invalid arguments
const fx0: Fixture = JSON.parse(readFileSync(join(fixtureDir, files[0]), "utf8"));
const badCs = unhex(fx0.decode[0].reply);
badCs[1] ^= 0x01;
throws("rejects corrupted checksum", () => core.decodeDeviceInfo(badCs));

const badStatus = unhex(fx0.decode.find((d) => d.name === "analog_key2")!.reply);
badStatus[4] = 0x40; // status = 0x10 (index does not exist)
throws("rejects error status 0x10", () => core.decodeAnalogKey2(badStatus, 0));

throws("rejects keyIndex < 0", () => core.getAnalogKey2(-1));
throws("rejects keyIndex > 255", () => core.getAnalogKey2(256));
throws("rejects stroke == 0", () => core.setAnalogKey2(0, {
  rawData: 0, rawUm: 0, zeroPos: 29800, maxValue: 10200, stroke: 0, rtMode: 2,
  polar: 0, switchType: 0, triggerLevel: 600, releaseLevel: 450,
  rapidTriggerTop: 1000, rapidTriggerArea: 3950, rapidTriggerLevel: 100, rapidReleaseLevel: 200,
}));

console.log(`sayodevice core: ${wasmPath}\n${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error("  FAIL", f);
  process.exit(1);
}
