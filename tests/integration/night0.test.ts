// Replays the official practice night exactly as the grader sends it.
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { graded, post, sleep } from "../helpers";

const night = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/night0.json"), "utf8"));

describe("Night 0 (P-03)", () => {
  it("matches every expected status and graded field", async () => {
    const results = new Map<number, { status: number; body: any }>();
    const deliveries: any[] = night.deliveries;
    let i = 0;
    while (i < deliveries.length) {
      const d = deliveries[i];
      if (d.wave === "seq") {
        const res = await post(d.event);
        results.set(i, { status: res.status, body: res.body });
        i++;
        continue;
      }
      // an out-of-order wave: collect consecutive deliveries of this wave, send in the wave's order, ~50 ms apart
      const wave = night.waves.find((w: any) => w.kind === d.wave);
      const group: number[] = [];
      while (i < deliveries.length && deliveries[i].wave === d.wave) group.push(i++);
      const order: number[] = wave?.order ?? group.map((g) => deliveries[g].event.seq);
      const pending = order.map(async (seq, k) => {
        const idx = group.find((g) => deliveries[g].event.seq === seq)!;
        await sleep(k * 50);
        const res = await post(deliveries[idx].event);
        results.set(idx, { status: res.status, body: res.body });
      });
      await Promise.all(pending);
    }
    deliveries.forEach((d, idx) => {
      const got = results.get(idx)!;
      expect({ seq: d.event.seq, status: got.status, body: graded(got.body) }).toEqual({ seq: d.event.seq, status: d.status, body: graded(d.body) });
    });
  });
});
