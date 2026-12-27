import { expect, test, type APIRequestContext, type Page, type WebSocketRoute } from "@playwright/test";

/** Read the chart's current zoom from the reporting-edges group transform. */
async function readZoom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const edge = document.querySelector<SVGPathElement>("path.org-reporting-edge");
    const g = edge?.closest("g");
    const m = g?.getAttribute("transform")?.match(/scale\(\s*([\d.]+)\s*\)/);
    return m ? +m[1] : 1;
  });
}

/** Sample the in-flight flow light: screen size and screen distance to the nearest reporting line. */
async function sampleLight(page: Page) {
  return page.evaluate(() => {
    // Defined inside the browser callback on purpose: Playwright serializes
    // this closure into the page, so Node-scope helpers are not visible in it
    // (they throw ReferenceError there). Keep browser-side helpers in here.
    function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len2 = dx * dx + dy * dy;
      if (len2 === 0) return Math.hypot(px - x1, py - y1);
      let t = ((px - x1) * dx + (py - y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }
    const light = document.querySelector<SVGCircleElement>("circle.org-flow-light");
    if (!light) return null;
    const cx = Number(light.getAttribute("cx"));
    const cy = Number(light.getAttribute("cy"));
    const box = light.getBoundingClientRect();

    // Parent <g transform="translate(x,y) scale(z)"> maps data space to screen space.
    let tx = 0;
    let ty = 0;
    let z = 1;
    const g = light.parentElement as SVGGraphicsElement | null;
    if (g) {
      const m = g.getAttribute("transform")?.match(/translate\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)\s*scale\(\s*([\d.]+)\s*\)/);
      if (m) {
        tx = +m[1];
        ty = +m[2];
        z = +m[3];
      }
    }
    const lx = cx * z + tx;
    const ly = cy * z + ty;

    let best = Infinity;
    for (const path of document.querySelectorAll<SVGPathElement>("path.org-reporting-edge")) {
      const d = path.getAttribute("d") || "";
      const pts: number[] = [];
      for (const part of d.matchAll(/([ML])\s*([\d.-]+)\s+([\d.-]+)/g)) {
        pts.push(+part[2], +part[3]);
      }
      for (let i = 2; i + 1 < pts.length; i += 2) {
        best = Math.min(best, distToSegment(lx, ly,
          pts[i - 2] * z + tx, pts[i - 1] * z + ty,
          pts[i] * z + tx, pts[i + 1] * z + ty));
      }
    }
    return { width: box.width, height: box.height, distanceToLine: best };
  });
}

test("org chart flow lights travel on reporting lines and stay screen-sized at low zoom", async ({ page, request }) => {
  // Seed a two-level org: a manager with a single engineer reporting to them.
  const company = await (await request.post("/api/companies", { data: { name: "Flow lights e2e" } })).json();
  try {
    const prefix = company.issuePrefix ?? company.prefix ?? company.urlKey;
    const mgr = await (await request.post(`/api/companies/${company.id}/agents`, {
      data: { name: "Manager", adapterType: "process" },
    })).json();
    const eng = await (await request.post(`/api/companies/${company.id}/agents`, {
      data: { name: "Engineer", adapterType: "process", reportsTo: mgr.id },
    })).json();

    // Pass the shared live-events socket through to the real server (messages
    // forward automatically in both directions), and keep the page-side route
    // handle so the test can inject one activity.logged frame carrying an
    // orgFlow hint. The frame MUST be injected into the page's stream: the
    // server only accepts live.hello/live.interests control frames from
    // clients, so an activity.logged sent server-ward is silently dropped and
    // no light would ever appear. Injected page-ward it is byte-for-byte the
    // kind of frame the server broadcasts after a real assignment, so the
    // light travels through the exact production path FlowLayer consumes.
    // The `as` on the initializer is deliberate. With `let x: T | null = null`,
    // TypeScript's control-flow analysis does not see the assignment made inside
    // the route callback, so it keeps the initializer's `null` narrowing; the
    // guard below would then narrow `x` to `never` and `x.send` fails to
    // typecheck (TS2339). Asserting the initializer to the full union keeps the
    // use-site type correct.
    let pageSocket = null as WebSocketRoute | null;
    await page.routeWebSocket("**/api/companies/*/events/ws", socket => {
      pageSocket = socket;
      socket.connectToServer();
    });

    // The agents page opens in list view; the org chart and its zoom controls
    // only appear once "Org chart view" is on. Use the company's own prefixed
    // route so the selected company matches the live socket's company.
    await page.goto(`/${prefix}/agents/all`);
    await page.getByRole("button", { name: "Org chart view" }).click();
    await expect(page.locator("path.org-reporting-edge").first()).toBeVisible();

    // Zoom out 3x (~0.8 each) and confirm zoom really ends in low-zoom territory.
    const zoomOut = page.getByRole("button", { name: "Zoom out" });
    await zoomOut.click();
    await zoomOut.click();
    await zoomOut.click();
    await page.waitForTimeout(300);
    const zoom = await readZoom(page);
    expect(zoom).toBeGreaterThanOrEqual(0.2);
    expect(zoom).toBeLessThanOrEqual(0.6);

    // Inject the live frame into the page's socket stream so a light appears.
    if (!pageSocket) throw new Error("live-events socket never connected");
    pageSocket.send(
      JSON.stringify({
        id: 1,
        companyId: company.id,
        type: "activity.logged",
        createdAt: new Date().toISOString(),
        toastEligible: false,
        // Mirrors the server's broadcast projection of a real issue.updated
        // assignment: action/entityType/entityId plus the orgFlow hint. The
        // server never forwards actor or details fields to clients, so the
        // client must not need them.
        payload: {
          action: "issue.updated",
          entityType: "issue",
          entityId: "e2e-flow-light",
          taskIdentityChanged: true,
          orgFlow: { kind: "out", fromAgentId: mgr.id, toAgentId: eng.id },
        },
      }),
    );

    // A light must appear. On the production build the demo (?orgFlow=demo) is
    // disabled, so without this injected hint no light ever shows. This is the
    // assertion that fails on the pre-fix code.
    const lights = page.locator("circle.org-flow-light");
    await expect(lights.first()).toBeVisible({ timeout: 10_000 });

    // Follow the light over its whole trip (~2s): every sampled frame must stay
    // on the reporting line (<= 2px screen) and stay screen-sized (>= 10px).
    const deadline = Date.now() + 4_000;
    let seen = false;
    while (Date.now() < deadline) {
      const sample = await sampleLight(page);
      if (sample) {
        seen = true;
        expect(sample.width).toBeGreaterThanOrEqual(10);
        expect(sample.height).toBeGreaterThanOrEqual(10);
        expect(sample.distanceToLine).toBeLessThanOrEqual(2);
      }
      await page.waitForTimeout(40);
    }
    expect(seen).toBe(true);
  } finally {
    await request.delete(`/api/companies/${company.id}`);
  }
});
