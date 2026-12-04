"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionModal } from "@/components/ActionModal";
import { BusyButton } from "@/components/BusyButton";
import { Kpi, Panel, Shell, useSession } from "@/components/Shell";
import { api, money } from "@/lib/api";
import { shopBusinessDate, shopMonthKey } from "@/lib/time";

type Row = { id: number; date: string; description: string; amount: number };

export default function OtherExpensesPage() {
  const user = useSession();
  const router = useRouter();
  const [month, setMonth] = useState(shopMonthKey());
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ date: shopBusinessDate(), description: "", amount: "" });

  async function load(nextMonth = month) {
    const data = await api<{ total: number; rows: Row[] }>(`/api/owner-expenses?month=${nextMonth}`);
    setRows(data.rows);
    setTotal(data.total);
  }

  useEffect(() => {
    if (!user) return;
    if (user.role !== "admin") {
      router.replace("/home");
      return;
    }
    setLoading(true);
    load(month)
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load"))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, month]);

  function openForm() {
    setError("");
    setForm({ date: shopBusinessDate(), description: "", amount: "" });
    setFormOpen(true);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/api/owner-expenses", {
        method: "POST",
        body: JSON.stringify({
          date: form.date,
          description: form.description.trim(),
          amount: Number(form.amount),
        }),
      });
      setFormOpen(false);
      const recordedMonth = form.date.slice(0, 7);
      if (recordedMonth !== month) setMonth(recordedMonth);
      else await load(month);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record");
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: Row) {
    if (!window.confirm(`Remove ${row.description}?`)) return;
    setError("");
    setBusy(true);
    try {
      await api(`/api/owner-expenses/${row.id}`, { method: "DELETE" });
      await load(month);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Other Expenses">
      {error && !formOpen ? <div className="alert alert-danger">{error}</div> : null}
      <div className="daily-summary" style={{ marginBottom: "1rem" }}>
        <Kpi label="Other Expenses" value={loading ? "…" : money(total)} />
      </div>
      <Panel
        title="Owner expenses"
        actions={
          <>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              style={{ minHeight: 40 }}
              disabled={busy}
            />
            <BusyButton variant="primary" onClick={openForm} busy={busy && !formOpen}>
              Record Other Expense
            </BusyButton>
          </>
        }
      >
        <p className="muted" style={{ marginTop: 0 }}>
          These are costs you carry as the owner. They stay off the manager&apos;s daily expenses and are not taken from
          the day&apos;s income.
        </p>
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th>Amount</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4}>{loading ? "Loading…" : "No other expenses this month."}</td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.date}</td>
                  <td>{row.description}</td>
                  <td>{money(row.amount)}</td>
                  <td>
                    <BusyButton variant="danger" onClick={() => remove(row)} disabled={busy}>
                      Remove
                    </BusyButton>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Panel>

      {formOpen ? (
        <ActionModal title="Record Other Expense" onClose={() => !busy && setFormOpen(false)} busy={busy}>
          {error ? <div className="alert alert-danger">{error}</div> : null}
          <form onSubmit={onSubmit} className="service-form">
            <div className="form-grid form-grid-2">
              <div className="form-group">
                <label>Date</label>
                <input
                  type="date"
                  required
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  disabled={busy}
                />
              </div>
              <div className="form-group">
                <label>Amount (RWF)</label>
                <input
                  type="number"
                  required
                  min={1}
                  step={1}
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  disabled={busy}
                />
              </div>
              <div className="form-group" style={{ gridColumn: "1 / -1" }}>
                <label>What was it for</label>
                <input
                  required
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  disabled={busy}
                />
              </div>
            </div>
            <div className="action-modal-footer">
              <BusyButton type="button" variant="danger" onClick={() => setFormOpen(false)} disabled={busy}>
                Cancel
              </BusyButton>
              <BusyButton type="submit" variant="primary" busy={busy}>
                {busy ? "Saving…" : "Save"}
              </BusyButton>
            </div>
          </form>
        </ActionModal>
      ) : null}
    </Shell>
  );
}
