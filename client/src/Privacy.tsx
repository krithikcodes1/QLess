import { api, useApp, useData, useAction } from "./common";

type Review = {
  _id: string;
  userId: string;
  status: "pending" | "reviewing" | "withdrawn" | "closed";
  createdAt: number;
  outcome?: string;
};
const path = "/privacy/deletions";
const labels = {
  pending: "Waiting for review",
  reviewing: "Under review",
  withdrawn: "Request withdrawn",
  closed: "Review closed",
};

export function DeletionPanel() {
  const { user, message } = useApp();
  const { busy, run } = useAction();
  const { data, refetch, isError } = useData<Review | null>(path, 30000);
  return (
    <section className="panel stack">
      <h2>Account deletion</h2>
      <p>
        Your campus administrator will review your request. Your account stays
        active while they check your balance, orders and refunds. Some
        transaction records may need to be kept.
      </p>
      {isError ? (
        <button className="btn dark" onClick={() => refetch()}>
          Retry loading request
        </button>
      ) : data === undefined ? (
        <p>Checking request…</p>
      ) : (
        <>
          {data && (
            <div className="card" role="status">
              <strong>{labels[data.status]}</strong>
              <p className="muted">
                Requested {new Date(data.createdAt).toLocaleString()}
              </p>
              {data.outcome && <p>{data.outcome}</p>}
              {data.status === "pending" && (
                <button
                  className="btn dark"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api(path + "/" + data._id, {}, "DELETE");
                      await refetch();
                      message("Request withdrawn.");
                    })
                  }
                >
                  Withdraw request
                </button>
              )}
            </div>
          )}
          {data?.status !== "pending" && data?.status !== "reviewing" && (
            <details>
              <summary>Request account deletion</summary>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = e.currentTarget;
                  const fields = new FormData(form);
                  run(async () => {
                    await api(path, {
                      password: fields.get("password"),
                      ...(user?.mfaEnabled
                        ? { mfaCode: fields.get("mfaCode") }
                        : {}),
                    });
                    form.reset();
                    await refetch();
                    message("Request sent for campus review.");
                  });
                }}
              >
                <label>
                  Confirm password
                  <input
                    type="password"
                    required
                    minLength={8}
                    maxLength={72}
                    name="password"
                    autoComplete="current-password"
                  />
                </label>
                {user?.mfaEnabled && (
                  <label>
                    Fresh authenticator code
                    <input
                      required
                      name="mfaCode"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      autoComplete="one-time-code"
                    />
                  </label>
                )}
                <button className="btn" disabled={busy}>
                  Send deletion request
                </button>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}

export function DeletionQueue() {
  const { message } = useApp();
  const { busy, run } = useAction();
  const { data, isError, refetch } = useData<Review[]>("/admin" + path, 30000);
  return (
    <details>
      <summary>Account deletion requests ({data?.length ?? "…"})</summary>
      <p>
        Review the oldest requests first. Closing a review records your
        response. It does not erase any data.
      </p>
      {isError && (
        <button className="btn dark" onClick={() => refetch()}>
          Retry loading requests
        </button>
      )}
      {data?.map((r) => (
        <form
          className="card stack"
          key={r._id}
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            run(async () => {
              await api(
                "/admin" + path + "/" + r._id,
                r.status === "pending"
                  ? { status: "reviewing" }
                  : { status: "closed", outcome: fields.get("outcome") },
                "PATCH",
              );
              await refetch();
              message(
                r.status === "pending"
                  ? "Review started."
                  : "Response recorded.",
              );
            });
          }}
        >
          <strong>
            {labels[r.status]} · {new Date(r.createdAt).toLocaleString()}
          </strong>
          <small style={{ overflowWrap: "anywhere" }}>
            Account ID {r.userId}
          </small>
          {r.status === "reviewing" && (
            <label>
              Response for the requester
              <textarea
                name="outcome"
                required
                minLength={10}
                maxLength={500}
                rows={3}
                placeholder="Explain what was removed or retained, why and any next steps. Omit personal details."
              />
            </label>
          )}
          <button className="btn dark" disabled={busy}>
            {r.status === "pending"
              ? "Start review"
              : "Record response and close"}
          </button>
        </form>
      ))}
    </details>
  );
}
