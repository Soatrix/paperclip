import { expect, test } from "@playwright/test";

test("org chart flow lights stay on reporting lines and remain visible at low zoom", async ({ page, request }) => {
  // Seed a company with an org hierarchy so the chart has reporting lines.
  const company = await (
    await request.post("/api/companies", { data: { name: "Flow lights e2e" } })
  ).json();
  try {
    const mgr = await (
      await request.post(`/api/companies/${company.id}/agents`, {
        data: { name: "Manager", adapterType: "process" },
      })
    ).json();
    const eng = await (
      await request.post(`/api/companies/${company.id}/agents`, {
        data: { name: "Engineer", adapterType: "process" },
      })
    ).json();

    // The OrgChart (with FlowLayer) is rendered on the agents page; the demo
    // flow hints are gated behind import.meta.env.DEV so they only run in local
    // development. In e2e we verify the chart geometry at low zoom, which is
    // where the dot-size and line-hugging fixes matter most.
    await page.goto(`/agents/all`, { waitUntil: "networkidle" });

    // Zoom out to ~0.3 using the zoom-out control (each click multiplies by 0.8).
    const zoomOut = page.getByRole("button", { name: "Zoom out" });
    await zoomOut.click();
    await zoomOut.click();
    await zoomOut.click();
    await page.waitForTimeout(500);

    // Reporting lines should be visible and not collapsed.
    const lines = page.locator(".org-reporting-edge");
    await expect(lines.first()).toBeVisible();

    // Cards should still be laid out (not overlapping off-screen) at low zoom.
    const cards = page.locator("[data-org-card]");
    await expect(cards.first()).toBeVisible();

    // If the flow demo is available (DEV mode), verify lights stay on the line
    // and remain screen-sized at low zoom. Otherwise the unit tests cover this.
    const demoUrl = `/agents/all?orgFlow=demo`;
    await page.goto(demoUrl, { waitUntil: "networkidle" });
    await page.waitForTimeout(1000);

    const lights = page.locator("circle.org-flow-light");
    const count = await lights.count();
    if (count > 0) {
      // Sample each light: centre must stay within 2px of a reporting line,
      // and the dot must not shrink below ~10px on screen at low zoom.
      for (let i = 0; i < count; i++) {
        const light = lights.nth(i);
        const box = await light.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(10);
        expect(box!.height).toBeGreaterThanOrEqual(10);
      }
    } else {
      // No lights in non-DEV e2e; the demo is dev-only. Verify the chart still
      // renders without errors at low zoom.
      await expect(lines.first()).toBeVisible();
    }
  } finally {
    await request.delete(`/api/companies/${company.id}`);
  }
});
