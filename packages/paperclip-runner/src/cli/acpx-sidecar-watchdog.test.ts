import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ACPX_SIDECAR_PROTOCOL_VERSION } from "../drivers/acpx/sidecar-protocol.js";
import { initializeRequest, SidecarProcess } from "../test-support/acpx-sidecar-process.js";

it.each(["settled", "unproven", "stream-lost", "drain-stuck-stream", "drain-stuck-result", "startup-stall", "startup-drained", "startup-signal"])("native sidecar retains unsettled turn until owned cleanup (%s)", async mode => {
  const root = mkdtempSync(join(tmpdir(), "acpx-watchdog-"));
  const loader = join(root, "loader.mjs"), fixture = join(root, "host.mjs");
  const base = new URL("../test-support/acpx-blocked-output-host.mjs", import.meta.url).href;
  writeFileSync(fixture, `import { AcpxRuntimeHost as Base } from ${JSON.stringify(base)};
    import { existsSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    export class AcpxRuntimeHost extends Base {
      static async open(options) {
        const host = await Base.open(options);
        Object.setPrototypeOf(host, this.prototype);
        return host;
      }
      isClosed() { return this.closed; }
      async close(options) {
        if (this.closed) return;
        if (["stream-lost", "unproven"].includes(process.env.TEST_STALL_MODE)) {
          writeFileSync(join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT,"close-started"), "");
          while (!existsSync(join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT,"allow-settlement"))) {
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
        await super.close(options);
      }
      startTurn({requestId}) {
        const host = this;
        let finishEvents;
        const cancelled = new Promise(resolve => { finishEvents = resolve; });
        const startup = process.env.TEST_STALL_MODE.startsWith("startup-");
        if (startup) writeFileSync(join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT,"prompt-started"), "");
        return {
          requestId, promptStarted: startup ? new Promise(() => {}) : Promise.resolve(), result: host.result,
          events: (async function* () {
            if (process.env.TEST_STALL_MODE === "stream-lost") {
              yield {type:"text_delta",text:"partial provider output"};
              throw new Error("fixture provider stream disconnected");
            }
            if (process.env.TEST_STALL_MODE === "drain-stuck-stream") {
              await new Promise(() => {});
            } else if (process.env.TEST_STALL_MODE === "drain-stuck-result") {
              await cancelled;
            } else {
              await host.result;
            }
          })(),
          cancel: async () => {
            if (["unproven", "startup-stall"].includes(process.env.TEST_STALL_MODE)) throw new Error("cleanup unproven");
            while (!existsSync(join(process.env.PAPERCLIP_TEST_OUTPUT_ROOT,"allow-settlement"))) {
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            finishEvents();
            if (process.env.TEST_STALL_MODE !== "drain-stuck-result") {
              host.settle({status:"cancelled",stopReason:"cancelled_after_runtime_close"});
            }
          },
        };
      }
    }`);
  writeFileSync(loader, `import { registerHooks } from "node:module"; import { pathToFileURL } from "node:url";
    registerHooks({resolve(specifier,context,next){
      if(context.parentURL?.includes("/acpx-runtime-sidecar.") && specifier.endsWith("/runtime-host.js"))
        return {url:pathToFileURL(${JSON.stringify(fixture)}).href,shortCircuit:true};
      return next(specifier,context);
    }});`);
  const sidecar = new SidecarProcess({loader, environment: {
    PAPERCLIP_TEST_OUTPUT_ROOT: root, TEST_STALL_MODE: mode,
    PAPERCLIP_ACPX_TURN_STALL_TIMEOUT_MS: "100", PAPERCLIP_ACPX_TURN_START_TIMEOUT_MS: "1000",
  }});
  const send = async (id: number, command: string, params: Record<string, unknown>) => {
    sidecar.write({protocolVersion: ACPX_SIDECAR_PROTOCOL_VERSION, id, command, params});
    return sidecar.next(frame => frame.id === id);
  };
  const diagnostic = (code: string) => (frame: Record<string, unknown>) =>
    frame.eventType === "runtime.diagnostic" && (frame.payload as Record<string, unknown>).code === code;
  const terminal = (frame: Record<string, unknown>) => frame.eventType === "runtime.turn_terminal";
  try {
    sidecar.write(initializeRequest(1,"codex"));
    expect(await sidecar.next(frame => frame.id === 1)).toMatchObject({ok:true});
    expect(await send(2,"session.open",{agent:"codex",model:"gpt-5.6-sol",runtimeDirectory:root,workingDirectory:root,
      normalizedSessionId:"watchdog-session",permissionMode:"deny-all",systemInstructions:"Synthetic stall.",tools:[]})).toMatchObject({ok:true});
    expect(await send(3,"run.attach",{runId:"watchdog-run",catalogRevision:1,tools:[]})).toMatchObject({ok:true});
    if (mode.startsWith("startup-")) {
      // Do not await the intentionally missing acknowledgement.
      sidecar.write({protocolVersion:ACPX_SIDECAR_PROTOCOL_VERSION,id:4,command:"turn.start",params:{turnId:"stalled-turn",message:"Wait."}});
      await vi.waitFor(() => expect(existsSync(join(root,"prompt-started"))).toBe(true));
      if (mode === "startup-signal") {
        expect(await sidecar.shutdown("SIGTERM")).toMatchObject({code:0,signal:null});
      } else {
        expect(await sidecar.next(diagnostic("acpx_turn_stall_detected"))).toMatchObject({turnId:"stalled-turn"});
        if (mode === "startup-drained") writeFileSync(join(root,"allow-settlement"), "");
        else expect(await sidecar.next(diagnostic("acpx_turn_stall_cleanup_unproven"))).toMatchObject({turnId:"stalled-turn"});
        await sidecar.next(diagnostic("sidecar_shutdown_requested"));
        expect(await sidecar.exited()).toMatchObject({code:0,signal:null});
      }
      expect(await sidecar.next(frame => frame.id === 4)).toMatchObject({ok:false});
      expect(JSON.parse(readFileSync(join(root,"provider-cleanup.json"),"utf8"))).toMatchObject({
        closeCount:1, code:0, signal:null,
      });
      if (mode === "startup-stall") expect(sidecar.pending(terminal)).toBe(0);
      return;
    }
    expect(await send(4,"turn.start",{turnId:"stalled-turn",message:"Wait."})).toMatchObject({ok:true});
    expect(await sidecar.next(diagnostic(mode === "stream-lost" ? "acpx_turn_stream_lost" : "acpx_turn_stall_detected"))).toMatchObject({turnId:"stalled-turn"});
    if (mode === "unproven") {
      expect(await sidecar.next(diagnostic("acpx_turn_stall_cleanup_unproven"))).toMatchObject({turnId:"stalled-turn"});
      await sidecar.next(diagnostic("sidecar_shutdown_requested"));
      // Shutdown must begin on its own, without a controller close or Stop.
      // Do not send further RPCs: shutdown pauses sidecar input admission.
      await vi.waitFor(() => expect(existsSync(join(root,"close-started"))).toBe(true));
      expect(existsSync(join(root,"provider-cleanup.json"))).toBe(false);
      expect(sidecar.pending(terminal)).toBe(0);
      writeFileSync(join(root,"allow-settlement"), "");
      expect(await sidecar.exited()).toMatchObject({code:0,signal:null});
      expect(JSON.parse(readFileSync(join(root,"provider-cleanup.json"),"utf8"))).toMatchObject({
        closeCount:1, code:0, signal:null,
      });
      // Physical retirement is not an observed provider result.
      expect(sidecar.pending(terminal)).toBe(0);
      return;
    }
    expect(await send(5,"turn.start",{turnId:"replacement-turn",message:"Do not replay."})).toMatchObject({ok:false});
    expect(sidecar.pending(terminal)).toBe(0);
    // A stale controller must not cancel or release another turn's fence.
    expect(await send(6,"turn.cancel",{turnId:"wrong-turn",reason:"stale controller"})).toMatchObject({ok:false});
    expect(await send(7,"turn.start",{turnId:"replacement-after-stale-cancel",message:"Do not replay."})).toMatchObject({ok:false});
    expect(sidecar.pending(terminal)).toBe(0);
    if (mode === "stream-lost") {
      writeFileSync(join(root,"allow-settlement"), "");
      expect(await sidecar.next(terminal)).toMatchObject({turnId:"stalled-turn",payload:{status:"failed",error:{providerTerminalObserved:false}}});
      expect(await send(8,"turn.start",{turnId:"replacement-after-stream-loss",message:"Do not reuse a retired provider."})).toMatchObject({ok:false});
      expect(sidecar.pending(terminal)).toBe(0);
    } else if (mode.startsWith("drain-stuck-")) {
      writeFileSync(join(root,"allow-settlement"), "");
      expect(await sidecar.next(diagnostic("acpx_turn_stall_drain_timeout"))).toMatchObject({turnId:"stalled-turn"});
      await sidecar.next(diagnostic("sidecar_shutdown_requested"));
      expect(await sidecar.exited()).toMatchObject({code:0,signal:null});
      expect(JSON.parse(readFileSync(join(root,"provider-cleanup.json"),"utf8"))).toMatchObject({
        closeCount:1, code:0, signal:null,
      });
      expect(sidecar.pending(terminal)).toBe(0);
    } else if (mode === "settled") {
      writeFileSync(join(root,"allow-settlement"), "");
      expect(await sidecar.next(terminal)).toMatchObject({turnId:"stalled-turn",payload:{status:"cancelled"}});
      expect(await send(8,"turn.cancel",{turnId:"stalled-turn",reason:"late duplicate stop"})).toMatchObject({ok:false});
      expect(sidecar.pending(terminal)).toBe(0);
    }
  } finally {
    // Release the synthetic gate even when an assertion fails.
    writeFileSync(join(root,"allow-settlement"), "");
    await sidecar.close();
    rmSync(root,{recursive:true,force:true});
  }
}, 15000);
