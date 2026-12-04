"use client";

import { useEffect, useState } from "react";
import { BarberReel } from "@/components/public/BarberReel";
import { BookingModal } from "@/components/public/BookingModal";
import { PublicShell } from "@/components/public/PublicShell";
import { PageSkeleton } from "@/components/Skeleton";
import { withBarberPortrait } from "@/lib/barberPortraits";
import { PublicBarber, publicApi } from "@/lib/publicApi";

export default function PublicTeamPage() {
  const [barbers, setBarbers] = useState<PublicBarber[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [bookBarber, setBookBarber] = useState<PublicBarber | null>(null);

  useEffect(() => {
    publicApi<PublicBarber[]>("/barbers")
      .then((rows) => setBarbers(rows.map(withBarberPortrait)))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  return (
    <PublicShell>
      <section className="public-section">
        <h2>The chairs</h2>
        <p className="lede">Every chair moves through from the right. Pause on one, open the profile, or book.</p>
        {error ? <p style={{ color: "#8b1f1f" }}>{error}</p> : null}
        {loading ? <PageSkeleton cards={2} kpis={0} /> : null}
        <BarberReel barbers={barbers} onBook={setBookBarber} />
        {!loading && barbers.length === 0 ? (
          <p style={{ color: "var(--mute)" }}>Barbers will appear here once the shop roster is active.</p>
        ) : null}
      </section>

      <BookingModal barber={bookBarber} open={Boolean(bookBarber)} onClose={() => setBookBarber(null)} />
    </PublicShell>
  );
}
