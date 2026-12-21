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
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Order } from "@qless/shared";
import { Scan } from "./Staff";
import { Invitations, type Invite } from "./Access";
import { cache, ctx, type Person } from "./common";

const mockScannerBehavior = {
  mode: "deny" as "deny" | "unavailable",
};

vi.mock("@yudiel/react-qr-scanner", () => ({
  Scanner: ({ onError }: { onError?: (err: unknown) => void }) => {
    useEffect(() => {
      if (mockScannerBehavior.mode === "deny") {
        onError?.(
          Object.assign(new Error("Permission denied"), {
            name: "NotAllowedError",
          }),
        );
      } else {
        onError?.(new Error("Device not found"));
      }
    }, [onError]);
    return <div data-testid="mock-camera-view">Camera active</div>;
  },
}));

const SAMPLE_STAFF: Person = {
  id: "staff-1",
  email: "kitchen@campus.test",
  role: "student",
  mfaEnabled: true,
  shops: [
    {
      _id: "shop-cb",
      name: "Campus Bites",
      code: "CB",
      paused: false,
      openMinute: 480,
      closeMinute: 1200,
      role: "kitchen",
    },
  ],
};

const SAMPLE_ORDERS: Order[] = [
  {
    _id: "ord-42",
    shopId: "shop-cb",
    customerId: "stu-1",
    token: "CB-042",
    day: "2026-12-21",
    deadline: Date.now() + 600_000,
    totalPaise: 9000,
    weight: 4,
    status: "READY",
    items: [
      {
        itemId: "item-1",
        name: "Masala Dosa",
        pricePaise: 9000,
        prepWeight: 4,
        quantity: 1,
      },
    ],
    history: [],
    createdAt: Date.now() - 300_000,
  },
  {
    _id: "ord-43",
    shopId: "shop-cb",
    customerId: "stu-2",
    token: "CB-043",
    day: "2026-12-21",
    deadline: Date.now() + 600_000,
    totalPaise: 6500,
    weight: 2,
    status: "PREPARING",
    items: [
      {
        itemId: "item-2",
        name: "Filter Coffee",
        pricePaise: 6500,
        prepWeight: 2,
        quantity: 1,
      },
    ],
    history: [],
    createdAt: Date.now() - 200_000,
  },
];

function renderWithApp(ui: React.ReactElement, user: Person = SAMPLE_STAFF) {
  return render(
    <QueryClientProvider client={cache}>
      <MemoryRouter>
        <ctx.Provider
          value={{
            user,
            simulator: true,
            demo: true,
            localEmail: false,
            staging: false,
            domain: "campus.test",
            cart: [],
            setCart: vi.fn(),
            online: true,
            shops: [],
            logout: vi.fn(),
            message: vi.fn(),
          }}
        >
          {ui}
        </ctx.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Pickup Scan (QR & Manual Fallback)", () => {
  beforeEach(() => {
    cache.clear();
    mockScannerBehavior.mode = "deny";
  });

  afterEach(() => {
    cleanup();
    cache.clear();
    vi.restoreAllMocks();
  });

  it("shows accessible camera-denied alert and keeps manual fallback usable when camera permission is denied", async () => {
    renderWithApp(<Scan read={vi.fn()} orders={SAMPLE_ORDERS} onCollect={vi.fn()} />);

    const toggleBtn = screen.getByTestId("toggle-camera-button");
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(screen.getByTestId("camera-denied-alert")).toBeTruthy();
    });

    const alert = screen.getByTestId("camera-denied-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Camera permission denied");
    expect(screen.getByTestId("manual-pickup-form")).toBeTruthy();
    expect(screen.getByTestId("toggle-camera-button").textContent).toContain(
      "Scan QR with camera",
    );
  });

  it("submits manual fallback token + pickup code for READY orders and rejects non-ready tokens", () => {
    const onCollect = vi.fn();
    const read = vi.fn();

    renderWithApp(
      <Scan read={read} orders={SAMPLE_ORDERS} onCollect={onCollect} />,
    );

    // Non-ready order (PREPARING) is rejected with inline alert
    fireEvent.change(screen.getByTestId("manual-token-input"), {
      target: { value: "CB-043" },
    });
    fireEvent.change(screen.getByTestId("manual-pickup-code-input"), {
      target: { value: "111222" },
    });
    fireEvent.submit(screen.getByTestId("manual-pickup-form"));

    expect(onCollect).not.toHaveBeenCalled();
    expect(screen.getByTestId("manual-pickup-error").textContent).toContain(
      "No matching ready order",
    );

    // Ready order succeeds case-insensitively
    fireEvent.change(screen.getByTestId("manual-token-input"), {
      target: { value: "cb-042" },
    });
    fireEvent.change(screen.getByTestId("manual-pickup-code-input"), {
      target: { value: "654321" },
    });
    fireEvent.submit(screen.getByTestId("manual-pickup-form"));

    expect(onCollect).toHaveBeenCalledTimes(1);
    expect(onCollect).toHaveBeenCalledWith(SAMPLE_ORDERS[0], "654321");

    // QR JSON paste fallback also works via read
    fireEvent.change(screen.getByTestId("manual-token-input"), {
      target: { value: '{"id":"ord-42","pickupCode":"654321"}' },
    });
    fireEvent.submit(screen.getByTestId("manual-pickup-form"));
    expect(read).toHaveBeenCalledWith('{"id":"ord-42","pickupCode":"654321"}');
  });
});

describe("Invitations Phase 1 expired & revoked handling", () => {
  beforeEach(() => {
    cache.clear();
  });

  afterEach(() => {
    cleanup();
    cache.clear();
    vi.restoreAllMocks();
  });

  it("disables actions and displays accessible alerts for expired and revoked staff invites", async () => {
    const invites: Invite[] = [
      {
        _id: "inv-exp",
        role: "kitchen",
        shopName: "Campus Bites",
        expires: new Date(Date.now() - 60_000).toISOString(),
        outgoing: false,
        recipientEmail: "staff@campus.test",
        status: "EXPIRED",
      },
      {
        _id: "inv-rev",
        role: "owner",
        shopName: "Spice Station",
        expires: new Date(Date.now() + 3_600_000).toISOString(),
        outgoing: false,
        recipientEmail: "staff@campus.test",
        status: "REVOKED",
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(invites), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    renderWithApp(<Invitations />);

    await waitFor(() => {
      expect(screen.getByTestId("invite-card-inv-exp")).toBeTruthy();
    });

    expect(screen.getByTestId("invite-status-inv-exp").textContent).toContain(
      "Expired",
    );
    expect(screen.getByTestId("invite-alert-inv-exp").textContent).toContain(
      "expired",
    );
    expect(screen.queryByTestId("invite-accept-inv-exp")).toBeNull();

    expect(screen.getByTestId("invite-status-inv-rev").textContent).toContain(
      "Revoked",
    );
    expect(screen.getByTestId("invite-alert-inv-rev").textContent).toContain(
      "revoked or withdrawn",
    );
    expect(screen.queryByTestId("invite-accept-inv-rev")).toBeNull();
    expect(screen.queryByTestId("invite-decline-inv-rev")).toBeNull();
  });

  it("handles server INVITATION_UNAVAILABLE when accepting a stale invite", async () => {
    const invites: Invite[] = [
      {
        _id: "inv-gone",
        role: "kitchen",
        shopName: "Green Bowl",
        expires: new Date(Date.now() + 3_600_000).toISOString(),
        outgoing: false,
        recipientEmail: "staff@campus.test",
        status: "PENDING",
      },
    ];

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/invitations") {
        return Promise.resolve(
          new Response(JSON.stringify(invites), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url === "/api/invitations/inv-gone" && init?.method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ code: "INVITATION_UNAVAILABLE" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.reject(new Error("Unexpected fetch: " + url));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithApp(<Invitations />);

    await waitFor(() => {
      expect(screen.getByTestId("invite-accept-inv-gone")).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-accept-inv-gone"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("invite-status-inv-gone").textContent).toContain(
        "Unavailable",
      );
    });
    expect(screen.getByTestId("invite-alert-inv-gone").textContent).toContain(
      "expired or was withdrawn",
    );
    expect(screen.queryByTestId("invite-accept-inv-gone")).toBeNull();
  });
});
