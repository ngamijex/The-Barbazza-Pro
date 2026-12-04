"use client";

import Link from "next/link";
import { useReducedMotion } from "framer-motion";
import { Stars } from "@/components/public/PublicShell";
import { mediaSrc, PublicBarber } from "@/lib/publicApi";

function ChairCard({
  barber,
  onBook,
  tabbable = true,
}: {
  barber: PublicBarber;
  onBook: (barber: PublicBarber) => void;
  tabbable?: boolean;
}) {
  return (
    <article className="barber-card barber-card--rich barber-reel-card">
      <div className="barber-card-media" style={{ backgroundImage: `url(${mediaSrc(barber.coverUrl)})` }}>
        <div className="barber-card-avatar" style={{ backgroundImage: `url(${mediaSrc(barber.avatarUrl)})` }} />
      </div>
      <div className="barber-card-body">
        <h3>{barber.name}</h3>
        <p className="barber-slogan">{barber.slogan}</p>
        {barber.bio ? (
          <p className="barber-card-desc">{barber.bio.length > 110 ? `${barber.bio.slice(0, 107)}…` : barber.bio}</p>
        ) : null}
        <div className="action-chips">
          {barber.actions.slice(0, 3).map((action) => (
            <span key={action}>{action}</span>
          ))}
        </div>
        <div className="barber-meta">
          <Stars value={barber.rating} />
          <span>
            {barber.reviews} review{barber.reviews === 1 ? "" : "s"}
          </span>
        </div>
        <div className="barber-card-actions">
          <Link href={`/team/${barber.id}`} className="btn-ghost-dark" tabIndex={tabbable ? undefined : -1}>
            View profile
          </Link>
          <button
            type="button"
            className="btn-ink"
            style={{ background: "var(--ink)", color: "#fff", border: "none" }}
            tabIndex={tabbable ? undefined : -1}
            onClick={() => onBook(barber)}
          >
            Book
          </button>
        </div>
      </div>
    </article>
  );
}

export function BarberReel({
  barbers,
  onBook,
}: {
  barbers: PublicBarber[];
  onBook: (barber: PublicBarber) => void;
}) {
  const reduceMotion = useReducedMotion();
  if (barbers.length === 0) return null;

  const seconds = Math.max(28, barbers.length * 9);
  const cards = (list: PublicBarber[]) =>
    list.map((barber) => <ChairCard key={barber.id} barber={barber} onBook={onBook} />);

  if (reduceMotion) {
    return <div className="barber-grid">{cards(barbers)}</div>;
  }

  return (
    <div className="barber-reel">
      <div className="barber-reel-track" style={{ animationDuration: `${seconds}s` }}>
        <div className="barber-reel-set">{cards(barbers)}</div>
        <div className="barber-reel-set" aria-hidden>
          {barbers.map((barber) => (
            <ChairCard key={`loop-${barber.id}`} barber={barber} onBook={onBook} tabbable={false} />
          ))}
        </div>
      </div>
    </div>
  );
}
