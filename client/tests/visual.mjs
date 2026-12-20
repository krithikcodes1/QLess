import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({
  channel: process.env.QLESS_BROWSER === "chromium" ? undefined : "chrome",
  headless: true,
});
try {
  const p = await browser.newPage();
  p.on("pageerror", (e) => console.log(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 120));
  });
  await p.goto(process.env.TEST_ORIGIN || "http://localhost:5173");
  await p.waitForTimeout(1100);
  for (const [width, height] of [
    [1440, 940],
    [390, 844],
    [1024, 850],
    [768, 1024],
    [360, 800],
    [320, 680],
  ]) {
    await p.setViewportSize({ width, height });
    await p.evaluate(() => document.fonts.ready);
    await p.locator("h1").waitFor();
    const dimensions = await p.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      lines: Math.round(
        document.querySelector("h1").clientHeight /
          parseFloat(getComputedStyle(document.querySelector("h1")).lineHeight),
      ),
    }));
    console.log(width, dimensions);
    assert.equal(dimensions.w, width);
    assert.equal(dimensions.lines, 3);
    await p.screenshot({ path: "/tmp/ql" + width + ".png" });
  }
} finally {
  await browser.close();
}
