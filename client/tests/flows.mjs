import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  channel: process.env.QLESS_BROWSER === "chromium" ? undefined : "chrome",
  headless: true,
});
const base = process.env.TEST_ORIGIN || "http://localhost:5173";
const errors = [];
async function page(width = 1280) {
  const p = await browser.newPage({ viewport: { width, height: 850 } });
  p.setDefaultTimeout(5500);
  p.on("pageerror", (e) => {
    console.log(e.message);
    errors.push(e);
  });
  p.on("response", (r) => {
    if (r.status() >= 400 && !r.url().endsWith("/me"))
      console.log(r.status(), r.url());
  });
  return p;
}
const snap = async (p, id) => {
  await p.waitForTimeout(300);
  await p.screenshot({ path: "/tmp/ql" + id + ".png" });
  const overflow = await p.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  if (overflow) errors.push(id + " overflows");
};
const btn = (p, name) =>
  p.getByRole("button", { name, exact: true }).first().click();
const see = (p, t) => p.getByText(t, { exact: true }).first().waitFor();
async function login(p, role) {
  await p.goto(base + "/signin");
  await btn(p, role.toLowerCase());
  await p.waitForURL(/(home|staff|counter|admin)/);
}
async function buy(p) {
  await p.goto(base + "/shops");
  await p.getByText("Campus Bites", { exact: true }).first().click();
  await btn(p, "Add");
  await p.getByText(/View cart/).click();
  await p.locator(".slotgrid button").first().click();
}
try {
  const signup = await page(360);
  await signup.goto(base + "/signin");
  await btn(signup, "New student? Create account");
  await signup.locator("input[name=email]").fill("newstudent@example.test");
  await signup.locator("input[name=registerNo]").fill("TEST2026001");
  await signup.locator("input[name=password]").fill("signup-test");
  await signup.locator("input[name=pin]").fill("0962");
  await btn(signup, "Send verification code");
  const inbox = signup.getByText(/Demo inbox/);
  await inbox.waitFor();
  await signup
    .locator("input[name=code]")
    .fill((await inbox.innerText()).slice(-6));
  await btn(signup, "Create account");
  await signup.waitForURL("**/home");
  await signup.goto(base + "/security");
  await signup.getByText("Request account deletion", { exact: true }).click();
  await signup.locator("details input[name=password]").fill("signup-test");
  await btn(signup, "Send deletion request");
  await see(signup, "Waiting for review");
  await btn(signup, "Withdraw request");
  await see(signup, "Request withdrawn");
  await signup.close();
  const p = await page(390);
  await login(p, "Student");
  await see(p, "Campus Bites");
  await snap(p, "home");
  await buy(p);
  await snap(p, "cart");
  await see(p, "Switch to Quick Snacks & review");
  await p.context().setOffline(true);
  await p.locator(".offline").waitFor();
  await p.context().setOffline(false);
  await p.locator(".offline").waitFor({ state: "hidden", timeout: 12000 });
  await p.getByPlaceholder("4 digits").fill("1234");
  await p.getByText(/Place order/).click();
  await p.locator(".ticketview").waitFor();
  const token = await p.locator(".ticketview h2").innerText();
  console.log("Purchased", token);
  await snap(p, "track");
  await btn(p, "I’m at the counter");
  await p.getByText(/Checked in at/).waitFor();
  const k = await page();
  await login(k, "Kitchen");
  const card = k.locator(".panel").filter({ hasText: token });
  await card.getByText("Start preparing").click();
  await p.locator("h2", { hasText: /preparing/i }).waitFor();
  await card.getByText("Mark ready").click();
  await p.locator("h2", { hasText: /^ready$/i }).waitFor();
  await snap(k, "staff");
  const board = await page();
  await board.goto(base + "/board/" + k.url().split("/").at(-1));
  await see(board, token);
  await p.locator(".secret summary").click();
  const credential = await p.locator(".secret code").innerText();
  await card.getByText("Scan to collect").click();
  await k.locator("input").fill(credential);
  await btn(k, "Use code");
  await p.locator("h2", { hasText: /collected/i }).waitFor();
  await board.getByText(token).waitFor({ state: "hidden" });
  await p.goto(base + "/history");
  await p.getByText("Reorder at current prices").first().click();
  await p.waitForURL("**/cart");
  await p.goto(base + "/wallet");
  await btn(p, "Add money");
  await p
    .getByText(/Pending · Simulate/)
    .first()
    .click();
  await p.getByText(/Pending · Simulate/).waitFor({ state: "hidden" });
  console.log("Live tracking, board, pickup, reorder and wallet OK");
  const v = await page();
  await buy(v);
  await v.getByText(/Reserve & continue/).click();
  await v.getByText(/Simulate payment/).click();
  await v.locator(".ticketview").waitFor();
  await snap(v, "guest");
  console.log("Guest OK");
  await k.getByText("Walk-in", { exact: true }).click();
  await btn(k, "Add");
  await k.locator(".slotgrid button").first().click();
  await k.locator("input[name=studentId]").fill("student");
  await btn(k, "Hand device to student");
  await k.locator("input[type=password]").fill("1234");
  await k.getByText(/Place order/).click();
  await see(k, "Print QR");
  const walk = await k.locator(".ticketview h2").innerText();
  await k.getByText("Kitchen queue").click();
  await see(k, walk);
  const w = k.locator(".panel").filter({ hasText: walk });
  await w.getByText("Replace QR").click();
  await k.locator("dialog[open] input[name=email]").fill("student@campus.test");
  await k.locator("dialog[open] input[name=reason]").fill("Lost receipt");
  await k.locator("dialog[open] input[type=checkbox]").check();
  await btn(k, "Invalidate old QR and replace");
  await see(k, "Print replacement");
  await btn(k, "Done");
  console.log("Walk-in added and QR replaced");
  await p.locator("summary").click();
  const qr = await p.locator("code").innerText();

  for (const role of ["Owner", "Admin", "Counter"]) {
    const a = await page(390);
    await login(a, role);
    await snap(a, role);
    if (role === "Admin") {
      await see(a, "Operations");
      await a
        .locator(".metrics")
        .getByText("₹0", { exact: true })
        .first()
        .waitFor();
    }
    if (role === "Owner") {
      await btn(a, "Menu & stock");
      await btn(a, "Add dish");
      const form = a.locator("dialog[open]");
      for (const [key, value] of Object.entries({
        name: "Mint Cooler",
        category: "Drinks",
        price: "45",
        weight: "1",
        description: "Fresh mint",
      }))
        await form.locator("input[name=" + key + "]").fill(value);
      await btn(a, "Save");
      await see(a, "Mint Cooler");
      await btn(a, "Reports");
      await btn(a, "Configure kitchen");
      await a
        .locator("dialog[open]")
        .getByText(/Preview · 48/)
        .waitFor();
      await btn(a, "Back");
      await btn(a, "Capacity controls");
      await btn(a, "Custom reduction");
      await a.locator("dialog[open] input").fill("35");
      await btn(a, "Save");
      await a.locator("dialog[open]").waitFor({ state: "hidden" });
    }
    if (role === "Counter") {
      await a.getByLabel("Or paste QR contents").fill(qr);
      await btn(a, "Use code");

      await btn(a, "₹100");
      await btn(a, "Credit wallet");
      await see(a, "Today · ₹100").catch(async () => {
        assert.match(await a.locator("h3").innerText(), /Today · ₹[1-9]/);
      });
      await btn(a, "Reconcile cash");
      await a.getByLabel("Cash counted in rupees").fill("99");
      await btn(a, "Record count");
      await a.getByText(/₹-1 difference/).waitFor();
      console.log("Counter deposit and cash discrepancy OK");
    }
  }
  await v.goto(base + "/");
  await v.getByRole("heading", { name: /Skip the queue/ }).waitFor();
  await v.getByText(/KITCHENS LIVE NOW/).waitFor();
  await v.getByText(/^LIVE · (CB-042|CC-019|SS-108)$/).waitFor();
  await v.getByText(/^(Accepted|Cooking|Ready Now|QR Scanned ✓)$/).waitFor();
  await v.getByRole("link", { name: "Continue as guest" }).click();
  await v.waitForURL("**/shops");
  await see(v, "Campus Bites");
  console.log("Welcome page, pickup preview and guest access OK");
  await v.goto(base + "/rush");
  await btn(v, "Play");
  await btn(v, "Pause");
  await btn(v, "End ↗");
  await btn(v, "Compare 5 seeds");
  await see(v, "Seed 46");
  await btn(v, "Suggest other shops");
  await btn(v, "Reset");
  await v.locator("input[type=range]").fill("25");
  await snap(v, "lab");
  await v.setViewportSize({ width: 360, height: 800 });
  await snap(v, "labmobile");
  console.log("Simulation controls and both layouts OK");
  assert.deepEqual(errors, []);
} catch (e) {
  for (const c of browser.contexts()) {
    const p = c.pages()[0];
    console.log(
      p.url().split("#")[0],
      (await p.locator("body").innerText()).slice(0, 240),
    );
  }
  throw e;
} finally {
  await browser.close();
}
