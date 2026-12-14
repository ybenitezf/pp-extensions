// The browser part of kimai-time-tracker: a Kimai rail button for the owner, and a panel with the day's digest.
// Opening the panel calls the module's digest route, and that call is the day's force-flush.

// 1, not 2: this part uses nothing that version 2 added, so it loads on Pi Pocket 0.18 too.
export const pocketApi = 1;

const panelId = "digest";

/** Moves a YYYY-MM-DD day key by `delta` days. */
export function shiftDay(day, delta) {
    const [year, month, date] = day.split("-").map(Number);

    return new Date(Date.UTC(year, month - 1, date + delta)).toISOString().slice(0, 10);
}

export default function setup(pocket) {
    // Panels came in 0.19.0 and are experimental: an older app has no `pocket.panel`, so this part does nothing.
    if (typeof pocket.panel !== "function") {
        return;
    }

    // The digest route is owner access, so guests and viewers get no button.
    const me = typeof pocket.me === "function" ? pocket.me() : null;

    if (me === null || me.role !== "owner") {
        return;
    }

    const { html, useState, useEffect } = pocket;

    function DigestPanel() {
        // `null` asks the route for today; the answer names the day that it flushed.
        const [day, setDay] = useState(null);
        const [answer, setAnswer] = useState(null);
        const [error, setError] = useState(null);
        const [loading, setLoading] = useState(false);
        const [pass, setPass] = useState(0);

        useEffect(() => {
            const stop = new AbortController();

            setLoading(true);
            setError(null);

            const path = day === null ? "digest" : `digest?day=${encodeURIComponent(day)}`;

            pocket.api(path, undefined, { signal: stop.signal }).then(
                (result) => {
                    if (stop.signal.aborted) {
                        return;
                    }
                    setAnswer(result);
                    setLoading(false);
                },
                (failure) => {
                    if (stop.signal.aborted) {
                        return;
                    }
                    setError(failure?.message ?? "The digest route did not answer.");
                    setLoading(false);
                },
            );

            return () => stop.abort();
        }, [day, pass]);

        // A row of another day stays out of the panel while the new day loads.
        const fresh = answer !== null && (day === null || answer.day === day) ? answer : null;
        const base = day ?? fresh?.day;
        const shownDay = base ?? "today";
        const rows = Array.isArray(fresh?.rows) ? fresh.rows : [];

        return html`<div class="kimai-panel">
            <div class="kimai-top">
                <div class="kimai-days">
                    <button
                        class="button kimai-button"
                        disabled=${base === undefined || loading}
                        onClick=${() => setDay(shiftDay(base, -1))}
                    >
                        Prev
                    </button>
                    <span class="kimai-day">${shownDay}</span>
                    <button
                        class="button kimai-button"
                        disabled=${base === undefined || loading}
                        onClick=${() => setDay(shiftDay(base, 1))}
                    >
                        Next
                    </button>
                </div>
                <button
                    class="button kimai-button"
                    disabled=${loading}
                    onClick=${() => setPass(pass + 1)}
                >
                    Refresh
                </button>
            </div>
            ${error !== null && html`<p class="kimai-error">${error}</p>`}
            ${loading && fresh === null && html`<p class="kimai-muted">Loading…</p>`}
            ${fresh !== null &&
            html`
                ${fresh.notice != null && html`<p class="kimai-notice">${fresh.notice}</p>`}
                ${rows.length === 0
                    ? html`<p class="kimai-muted">No activity on this day.</p>`
                    : html`<ul class="kimai-rows">
                          ${rows.map(
                              (row) => html`<li class="kimai-row" key=${`${row.project}\n${row.activity}`}>
                                  <div class="kimai-activity">
                                      <span class="kimai-activity-name">${row.activity}</span>
                                      <span class="kimai-muted">${row.project}</span>
                                  </div>
                                  <div class="kimai-numbers">
                                      <span>${row.bookedMinutes} min booked</span>
                                      <span class="kimai-muted">${row.heldMinutes} min held</span>
                                  </div>
                                  ${Array.isArray(row.heldReasons) &&
                                  row.heldReasons.length > 0 &&
                                  html`<span class="kimai-reason">${row.heldReasons.join(", ")}</span>`}
                              </li>`,
                          )}
                      </ul>`}
            `}
        </div>`;
    }

    pocket.style("look.css");
    pocket.panel({ id: panelId, title: "Kimai", component: DigestPanel });
    pocket.rail({ id: panelId, title: "Kimai", icon: "clock", panel: panelId });
}
