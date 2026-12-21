// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  act,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  DirectUpiCheckout,
  StudentDirectUpiRoute,
  getUpiIntentStorageKey,
  savePersistedUpiIntent,
  type UpiIntentRecovery,
} from "./DirectUpiCheckout";
import { ctx, type Line, type Person, type Slot } from "./common";

const SAMPLE_SHOP = { _id: "shop-cb", name: "Campus Bites" };

const SAMPLE_STUDENT: Person = {
  id: "stu-1",
  email: "student@campus.test",
  registerNo: "23CS001",
  role: "student",
  mfaEnabled: false,
  shops: [],
};

const SAMPLE_CART: Line[] = [
  {
    _id: "item-1",
    shopId: "shop-cb",
    name: "Masala Dosa",
    description: "Crispy dosa with sambar",
    category: "South Indian",
    pricePaise: 9000,
    prepWeight: 4,
    available: true,
    quantity: 2,
  },
  {
    _id: "item-2",
    shopId: "shop-cb",
    name: "Filter Coffee",
    description: "Hot degree coffee",
    category: "Beverages",
    pricePaise: 6550,
    prepWeight: 2,
    available: true,
    quantity: 1,
  },
];

const BASE_NOW = new Date("2026-12-21T10:00:00.000Z").getTime();

const SAMPLE_SLOTS: Slot[] = [
  {
    deadline: BASE_NOW + 20 * 60 * 1000,
    remaining: 18,
    effective: 24,
    used: 6,
    reserved: 0,
    carry: 0,
    excess: 0,
    base: 24,
  },
  {
    deadline: BASE_NOW + 30 * 60 * 1000,
    remaining: 24,
    effective: 24,
    used: 0,
    reserved: 0,
    carry: 0,
    excess: 0,
    base: 24,
  },
];

function renderStudentRoute(opts: {
  cart?: Line[];
  setCart?: (c: Line[]) => void;
  message?: (s: string) => void;
}) {
  return render(
    <MemoryRouter initialEntries={["/upi-checkout"]}>
      <ctx.Provider
        value={{
          user: SAMPLE_STUDENT,
          simulator: true,
          demo: true,
          localEmail: false,
          staging: false,
          domain: "campus.test",
          cart: opts.cart ?? SAMPLE_CART,
          setCart: opts.setCart ?? vi.fn(),
          online: true,
          shops: [
            {
              _id: "shop-cb",
              name: "Campus Bites",
              code: "CB",
              paused: false,
              openMinute: 480,
              closeMinute: 1200,
            },
          ],
          logout: vi.fn(),
          message: opts.message ?? vi.fn(),
        }}
      >
        <StudentDirectUpiRoute />
      </ctx.Provider>
    </MemoryRouter>,
  );
}

describe("DirectUpiCheckout", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders exact final amount in rupees from paise line items", () => {
    render(
      <DirectUpiCheckout
        shop={SAMPLE_SHOP}
        cart={SAMPLE_CART}
        slots={SAMPLE_SLOTS}
        selectedDeadline={SAMPLE_SLOTS[0].deadline}
        onSelectDeadline={vi.fn()}
        holdExpiresAt={BASE_NOW + 120_000}
        pin="1234"
        onPinChange={vi.fn()}
        onStartUpiCheckout={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const amountEl = screen.getByTestId("final-amount");
    expect(amountEl.textContent).toBe("₹245.5");

    const payBtn = screen.getByTestId("upi-pay-button");
    expect(payBtn.textContent).toContain("Pay via UPI · ₹245.5");
  });

  it("ticks the hold expiry countdown every second, disables payment at 00:00, and supports hold refresh", () => {
    const holdExpiresAt = BASE_NOW + 10_000;
    const onRefreshHold = vi.fn();

    render(
      <DirectUpiCheckout
        shop={SAMPLE_SHOP}
        cart={SAMPLE_CART}
        slots={SAMPLE_SLOTS}
        selectedDeadline={SAMPLE_SLOTS[0].deadline}
        onSelectDeadline={vi.fn()}
        holdExpiresAt={holdExpiresAt}
        pin="1234"
        onPinChange={vi.fn()}
        onStartUpiCheckout={vi.fn().mockResolvedValue(undefined)}
        onRefreshHold={onRefreshHold}
      />,
    );

    const countdown = screen.getByTestId("hold-countdown");
    const payBtn = screen.getByTestId("upi-pay-button") as HTMLButtonElement;

    expect(countdown.textContent).toBe("00:10");
    expect(payBtn.disabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("hold-countdown").textContent).toBe("00:07");
    expect((screen.getByTestId("upi-pay-button") as HTMLButtonElement).disabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(7000);
    });
    expect(screen.getByTestId("hold-countdown").textContent).toBe("00:00");
    const card = screen.getByTestId("hold-countdown-card");
    expect(card.getAttribute("role")).toBe("alert");
    expect(card.textContent).toContain("HOLD EXPIRED");
    expect((screen.getByTestId("upi-pay-button") as HTMLButtonElement).disabled).toBe(true);

    const refreshBtn = screen.getByTestId("refresh-hold-button");
    fireEvent.click(refreshBtn);
    expect(onRefreshHold).toHaveBeenCalledTimes(1);
  });

  it("prevents double-tap while submitting the hosted UPI checkout", async () => {
    let resolvePending!: () => void;
    const pendingPromise = new Promise<void>((resolve) => {
      resolvePending = resolve;
    });
    const onStartUpiCheckout = vi.fn().mockReturnValue(pendingPromise);

    render(
      <DirectUpiCheckout
        shop={SAMPLE_SHOP}
        cart={SAMPLE_CART}
        slots={SAMPLE_SLOTS}
        selectedDeadline={SAMPLE_SLOTS[0].deadline}
        onSelectDeadline={vi.fn()}
        holdExpiresAt={BASE_NOW + 60_000}
        pin="1234"
        onPinChange={vi.fn()}
        onStartUpiCheckout={onStartUpiCheckout}
      />,
    );

    const payBtn = screen.getByTestId("upi-pay-button") as HTMLButtonElement;
    expect(payBtn.disabled).toBe(false);

    fireEvent.click(payBtn);
    expect(onStartUpiCheckout).toHaveBeenCalledTimes(1);
    expect(payBtn.disabled).toBe(true);
    expect(payBtn.textContent).toContain("Opening UPI checkout…");

    fireEvent.click(payBtn);
    expect(onStartUpiCheckout).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePending();
      await pendingPromise;
    });
    expect(payBtn.disabled).toBe(false);
    expect(payBtn.textContent).toContain("Pay via UPI · ₹245.5");
  });

  it("keeps wallet-funding and guest-checkout controls hidden", () => {
    render(
      <DirectUpiCheckout
        shop={SAMPLE_SHOP}
        cart={SAMPLE_CART}
        slots={SAMPLE_SLOTS}
        selectedDeadline={SAMPLE_SLOTS[0].deadline}
        onSelectDeadline={vi.fn()}
        holdExpiresAt={BASE_NOW + 60_000}
        pin="1234"
        onPinChange={vi.fn()}
        onStartUpiCheckout={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const container = screen.getByTestId("direct-upi-checkout");

    expect(screen.queryByRole("button", { name: /add\s*₹/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /top[\s-]*up/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /wallet/i })).toBeNull();
    expect(container.textContent).not.toMatch(/Wallet balance/i);

    expect(screen.queryByRole("button", { name: /guest/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /visitor/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /guest/i })).toBeNull();
    expect(screen.queryByPlaceholderText(/guest/i)).toBeNull();
  });
});

describe("StudentDirectUpiRoute persistence & recovery", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("persists intent reference on submit and protects against duplicate submit", async () => {
    let resolveStart!: (val: Response) => void;
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/shops/shop-cb/upi-intents" && init?.method === "POST") {
        return new Promise<Response>((resolve) => {
          resolveStart = resolve;
        });
      }
      if (url === "/api/upi/intents/intent-101") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              intentId: "intent-101",
              state: "PENDING",
              amountPaise: 24550,
            } satisfies UpiIntentRecovery),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new Error("Unexpected fetch: " + url));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderStudentRoute({});

    fireEvent.change(screen.getByPlaceholderText("4 digits"), {
      target: { value: "1234" },
    });

    const payBtn = screen.getByTestId("upi-pay-button");
    fireEvent.click(payBtn);
    fireEvent.click(payBtn);

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/shops/shop-cb/upi-intents" &&
        (init as RequestInit)?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
    expect(
      (postCalls[0][1] as RequestInit & { headers: Record<string, string> })
        .headers["Idempotency-Key"],
    ).toBeTruthy();

    await act(async () => {
      resolveStart(
        new Response(
          JSON.stringify({
            intentId: "intent-101",
            state: "PENDING",
            amountPaise: 24550,
          } satisfies UpiIntentRecovery),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId("direct-upi-recovery")).toBeTruthy();
    });

    const raw = localStorage.getItem(getUpiIntentStorageKey(SAMPLE_STUDENT.id));
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).intentId).toBe("intent-101");
  });

  it("recovers PENDING state across page reload with accessible cue and refresh action", async () => {
    savePersistedUpiIntent(SAMPLE_STUDENT.id, {
      intentId: "intent-pending",
      shopId: "shop-cb",
      shopName: "Campus Bites",
      deadline: BASE_NOW + 1_200_000,
      amountPaise: 24550,
      holdExpiresAt: BASE_NOW + 60_000,
      idempotencyKey: "idem-p",
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          intentId: "intent-pending",
          state: "PENDING",
          amountPaise: 24550,
        } satisfies UpiIntentRecovery),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    // Reload with empty cart simulates browser reload after checkout
    renderStudentRoute({ cart: [] });

    await waitFor(() => {
      expect(screen.getByTestId("recovery-badge").textContent).toContain(
        "Status: Pending",
      );
    });

    const banner = screen.getByTestId("recovery-status-banner");
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.textContent).toContain("Payment pending confirmation");

    const refreshBtn = screen.getByTestId("upi-refresh-status");
    await act(async () => {
      fireEvent.click(refreshBtn);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/upi/intents/intent-pending",
      expect.any(Object),
    );
  });

  it("recovers FAILED state across page reload and allows retrying checkout", async () => {
    savePersistedUpiIntent(SAMPLE_STUDENT.id, {
      intentId: "intent-failed",
      shopId: "shop-cb",
      shopName: "Campus Bites",
      deadline: BASE_NOW + 1_200_000,
      amountPaise: 24550,
      holdExpiresAt: BASE_NOW + 60_000,
      idempotencyKey: "idem-f",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            intentId: "intent-failed",
            state: "FAILED",
            amountPaise: 24550,
            reason: "UPI collect request declined by bank.",
          } satisfies UpiIntentRecovery),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    renderStudentRoute({ cart: SAMPLE_CART });

    await waitFor(() => {
      expect(screen.getByTestId("recovery-badge").textContent).toContain(
        "Status: Failed",
      );
    });

    const banner = screen.getByTestId("recovery-status-banner");
    expect(banner.getAttribute("role")).toBe("alert");
    expect(banner.textContent).toContain("Payment failed");
    expect(banner.textContent).toContain("UPI collect request declined by bank.");

    const retryBtn = screen.getByTestId("upi-retry-button");
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId("direct-upi-checkout")).toBeTruthy();
    });
    expect(localStorage.getItem(getUpiIntentStorageKey(SAMPLE_STUDENT.id))).toBeNull();
  });

  it("recovers CONFIRMED state across page reload with token, tracking link, and order-linked issue reporting", async () => {
    savePersistedUpiIntent(SAMPLE_STUDENT.id, {
      intentId: "intent-confirmed",
      shopId: "shop-cb",
      shopName: "Campus Bites",
      deadline: BASE_NOW + 1_200_000,
      amountPaise: 24550,
      holdExpiresAt: BASE_NOW + 60_000,
      idempotencyKey: "idem-c",
    });

    const setCart = vi.fn();
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/upi/intents/intent-confirmed") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              intentId: "intent-confirmed",
              state: "CONFIRMED",
              amountPaise: 24550,
              order: {
                _id: "ord-42",
                token: "CB-042",
                deadline: BASE_NOW + 1_200_000,
                status: "ACCEPTED",
              },
            } satisfies UpiIntentRecovery),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url === "/api/support/tickets" && init?.method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ _id: "tkt-1" }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.reject(new Error("Unexpected fetch: " + url));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderStudentRoute({ cart: SAMPLE_CART, setCart });

    await waitFor(() => {
      expect(screen.getByTestId("recovery-badge").textContent).toContain(
        "Status: Confirmed",
      );
    });

    expect(setCart).toHaveBeenCalledWith([]);
    expect(screen.getByTestId("confirmed-order-token").textContent).toBe("CB-042");
    expect(screen.getByTestId("view-order-link").getAttribute("href")).toBe(
      "/orders/ord-42",
    );

    // Order-linked issue reporting
    fireEvent.click(screen.getByTestId("report-issue-toggle"));
    fireEvent.change(screen.getByTestId("issue-subject-input"), {
      target: { value: "Missing chutney" },
    });
    fireEvent.change(screen.getByTestId("issue-description-input"), {
      target: { value: "Order CB-042 did not include chutney." },
    });

    await act(async () => {
      fireEvent.submit(screen.getByTestId("issue-report-form"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("issue-submitted-banner").textContent).toContain(
        "CB-042",
      );
    });

    const ticketCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/support/tickets" && (init as RequestInit)?.method === "POST",
    );
    expect(ticketCall).toBeTruthy();
    const ticketBody = JSON.parse((ticketCall![1] as RequestInit).body as string);
    expect(ticketBody).toMatchObject({
      category: "order",
      token: "CB-042",
      orderId: "ord-42",
      intentId: "intent-confirmed",
    });
  });

  it("recovers REFUND_PENDING state across page reload with refund reference and refund issue category", async () => {
    savePersistedUpiIntent(SAMPLE_STUDENT.id, {
      intentId: "intent-refund",
      shopId: "shop-cb",
      shopName: "Campus Bites",
      deadline: BASE_NOW + 1_200_000,
      amountPaise: 24550,
      holdExpiresAt: BASE_NOW + 60_000,
      idempotencyKey: "idem-r",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            intentId: "intent-refund",
            state: "REFUND_PENDING",
            amountPaise: 24550,
            refundReference: "RFND-9981",
          } satisfies UpiIntentRecovery),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    renderStudentRoute({ cart: [] });

    await waitFor(() => {
      expect(screen.getByTestId("recovery-badge").textContent).toContain(
        "Status: Refund Pending",
      );
    });

    const banner = screen.getByTestId("recovery-status-banner");
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.textContent).toContain("Refund pending");
    expect(screen.getByTestId("refund-reference").textContent).toBe("RFND-9981");
  });
});
