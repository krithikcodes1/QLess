import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  channel: process.env.QLESS_BROWSER === "chromium" ? undefined : "chrome",
  headless: true,
});
try {
  const p = await browser.newPage({
    offline: true,
    viewport: { width: 1280, height: 860 },
  });
  p.setDefaultTimeout(5500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (r.url().startsWith("http")) errors.push("network request");
  });
  await p.goto(new URL("../../QLess-Demo.html", import.meta.url).href);
  await p.getByText("Follow one customer.").waitFor();
  await p.locator(".journey").scrollIntoViewIfNeeded();
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(500);
  await p.screenshot({ path: "/tmp/qljourney.png" });
  const button = (name) => p.getByRole("button", { name, exact: true }).click();
  assert.match(
    await p.locator(".journeys article").first().innerText(),
    /Special sold out/,
  );
  await p.getByText("Try a pickup exception").click();
  await button("Show token only");
  await button("Lose receipt");
  await button("Verify ID and replace");
  await button("Scan original QR");
  await p.getByText(/Old QR refused/).waitFor();
  await button("Scan replacement QR");
  await button("Scan replacement QR");
  await p.getByText(/Already collected/).waitFor();
  await button("Slow cash payments");
  await button("Pickup delay");
  await p.getByLabel("Choose an arrival").selectOption("0");
  await p.getByLabel("Customers").selectOption("250");
  await button("End ↗");
  const download = p.waitForEvent("download");
  await p.getByText(/Download results/).click();
  const file = await download;
  assert.equal(await file.failure(), null);
  for (const width of [320, 390, 768, 1024, 1440]) {
    await p.setViewportSize({ width, height: 850 });
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
  }
  assert.deepEqual(errors, []);
  console.log("Offline demo, QR exception, export and 5 viewport sizes OK");
} finally {
  await browser.close();
}
